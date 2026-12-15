// The verdict review queue HTTP routes. The case logic lives in server/verdict.ts.

import { Router } from 'express';
import { gunzipSync } from 'node:zlib';
import { accountId } from '../../auth';
import { RateLimiter } from '../../security';
import {
  castVote,
  caseStmt,
  closeDueCases,
  ensureExamClip,
  json,
  practiceIds,
  publicVerifier,
  replayStmt,
  startExam,
  startPractice,
  submitExam,
  verdictEligibility,
  verdictState,
  verifierRow,
  type CaseRow,
  type ExamAnswer,
  type VoteInput,
} from '../../verdict';

export const verdictRouter = Router();

const SWEEP_MS = 60_000;

// Close everything already due (server boot), then keep the queue turning.
export function startVerdictSweeper(): void {
  try {
    closeDueCases();
  } catch (err) {
    console.warn('[verdict] initial sweep failed:', err instanceof Error ? err.message : String(err));
  }
  const timer = setInterval(() => {
    try {
      closeDueCases();
    } catch (err) {
      console.warn('[verdict] sweep failed:', err instanceof Error ? err.message : String(err));
    }
  }, SWEEP_MS);
  timer.unref?.();
}

const examStarts = new RateLimiter(5, 10 * 60_000);
const votes = new RateLimiter(40, 60_000);
const replayFetches = new RateLimiter(30, 60_000);
const practiceStarts = new RateLimiter(6, 10 * 60_000);

verdictRouter.get('/verdict', (req, res) => {
  res.json(verdictState(accountId(req)));
});

// The case's match footage. Reviewer-only, never the accused's own case, and
// never public: this is evidence, not a shareable replay.
verdictRouter.get('/verdict/cases/:id/replay', (req, res) => {
  const id = accountId(req);
  const eligibility = verdictEligibility(id);
  if (!eligibility.eligible) {
    res.status(eligibility.reason === 'banned' ? 403 : 401).json({ error: eligibility.reason || 'sign_in' });
    return;
  }
  if (!replayFetches.allow(id)) {
    res.status(429).json({ error: 'rate_limited' });
    return;
  }
  const row = verifierRow(id);
  const c = caseStmt.get(String(req.params.id ?? '')) as CaseRow | undefined;
  if (!c) {
    res.status(404).json({ error: 'unknown_case' });
    return;
  }
  // Exam and practice dossiers belong to one account: an exam taker has not
  // passed yet (status 'none'), so the active-reviewer gate must not apply to
  // them — membership of their own dossier list is what grants access.
  if (c.kind === 'exam') {
    const mine = json<string[]>(row.exam_cases, []).includes(c.id) || practiceIds(id).includes(c.id);
    if (!mine) {
      res.status(404).json({ error: 'unknown_case' });
      return;
    }
  } else {
    if (row.status !== 'active') {
      res.status(403).json({ error: 'not_verified' });
      return;
    }
    if (c.target_id && c.target_id === id) {
      res.status(403).json({ error: 'own_case' });
      return;
    }
  }
  // Exam clips are cheap to rebuild: never 404 a dossier we can still serve.
  if (c.kind === 'exam') ensureExamClip(c);
  const rec = replayStmt.get(c.id) as { map_id: string; duration_ms: number; data: Buffer } | undefined;
  if (!rec || !Buffer.isBuffer(rec.data) || rec.data.length < 10) {
    res.status(404).json({ error: 'no_replay' });
    return;
  }
  res.setHeader('Content-Type', 'application/octet-stream');
  // Private: a case replay is evidence for the reviewer, not a cacheable asset.
  res.setHeader('Cache-Control', 'private, max-age=60');
  res.setHeader('Vary', 'Accept-Encoding');
  res.setHeader('X-Replay-Map', rec.map_id);
  res.setHeader('X-Robots-Tag', 'noindex');
  if (req.acceptsEncodings('gzip')) {
    res.setHeader('Content-Encoding', 'gzip');
    res.send(rec.data);
  } else {
    res.send(gunzipSync(rec.data));
  }
});

// Constructed clips for a verified reviewer. Never graded, never in the queue.
verdictRouter.post('/verdict/practice/start', (req, res) => {
  const id = accountId(req);
  if (!id) {
    res.status(401).json({ error: 'sign_in' });
    return;
  }
  if (!practiceStarts.allow(id)) {
    res.status(429).json({ error: 'rate_limited' });
    return;
  }
  const out = startPractice(id);
  if (!out.ok) {
    res.status(out.error === 'not_verified' ? 403 : 401).json({ error: out.error });
    return;
  }
  res.json({ practice: out.practice, state: verdictState(id) });
});

verdictRouter.post('/verdict/exam/start', (req, res) => {
  const id = accountId(req);
  const eligibility = verdictEligibility(id);
  if (!eligibility.eligible) {
    res.status(eligibility.reason === 'banned' ? 403 : 401).json({ error: eligibility.reason });
    return;
  }
  if (!examStarts.allow(id)) {
    res.status(429).json({ error: 'rate_limited' });
    return;
  }
  const out = startExam(id);
  if (!out.ok) {
    res.status(out.error === 'already_verified' ? 409 : 403).json({ error: out.error, retakeAt: out.retakeAt });
    return;
  }
  res.json({ exam: out.cases });
});

verdictRouter.post('/verdict/exam/submit', (req, res) => {
  const id = accountId(req);
  const eligibility = verdictEligibility(id);
  if (!eligibility.eligible) {
    res.status(eligibility.reason === 'banned' ? 403 : 401).json({ error: eligibility.reason });
    return;
  }
  const body = (req.body ?? {}) as { answers?: unknown };
  const answers = Array.isArray(body.answers) ? (body.answers as ExamAnswer[]) : [];
  const out = submitExam(id, answers);
  if ('error' in out) {
    res.status(400).json({ error: out.error });
    return;
  }
  res.json({ result: out, verifier: publicVerifier(verifierRow(id)), state: verdictState(id) });
});

verdictRouter.post('/verdict/vote', (req, res) => {
  const id = accountId(req);
  if (!id) {
    res.status(401).json({ error: 'sign_in' });
    return;
  }
  if (!votes.allow(id)) {
    res.status(429).json({ error: 'rate_limited' });
    return;
  }
  const body = (req.body ?? {}) as Partial<VoteInput>;
  const out = castVote(id, {
    caseId: String(body.caseId ?? ''),
    verdict: (body.verdict === 'cheat' ? 'cheat' : 'clean') as 'cheat' | 'clean',
    methods: body.methods,
  });
  if (!out.ok) {
    const status =
      out.error === 'sign_in' || out.error === 'not_eligible'
        ? 401
        : out.error === 'not_verified' || out.error === 'own_case'
          ? 403
          : out.error === 'already_voted'
            ? 409
            : 400;
    res.status(status).json({ error: out.error });
    return;
  }
  res.json({ ok: true, verifier: out.verifier, remaining: out.remaining });
});
