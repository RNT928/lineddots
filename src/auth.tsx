import { authApiFetch } from './backend';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { DeckButton, DeckTab, ModalShell, TextButton } from './deck';
import { Field } from './panels/parts';
import { RobotCheck } from './robot-check';
import {
  assertPasskey,
  passkeysSupported,
  registerPasskey,
  type PasskeyCreationOptions,
  type PasskeyInfo,
  type PasskeyRequestOptions,
} from './webauthn';

// Client auth: guest by default, optional account. The session lives in an
// httpOnly cookie set by the server, so the client only holds the username (or
// null = guest). Progression is bound to the account server-side.

export type Account = {
  username: string;
  isAdmin: boolean;
  isVerified: boolean;
  isPlus: boolean; // paid membership badge (server/subscription.ts)
  email: string | null; // address on the account (for password reset)
  emailVerified: boolean; // the owner confirmed it (not the staff badge)
} | null;

// What the account has turned on for sign-in (the TOTP secret never leaves the
// server; passkeys are listed by name only).
export type SecurityStatus = {
  totp: boolean;
  totpPending: boolean;
  passkeys: PasskeyInfo[];
};

// A password login that still needs its second factor: the server answers with
// a short-lived ticket, not a session.
export type LoginResult = { error: string; ticket?: string } | null;

export type AuthApi = {
  account: Account;
  ready: boolean; // false until the initial /me check resolves
  passkeysSupported: boolean;
  // Both take the robot-check ticket: the server refuses them without one.
  login: (username: string, password: string, robot: string) => Promise<LoginResult>;
  // Second step for an account with an authenticator app turned on.
  loginTotp: (ticket: string, code: string) => Promise<string | null>;
  // Passwordless sign-in with a passkey (Face ID, Touch ID, Windows Hello, key).
  loginWithPasskey: (username?: string) => Promise<string | null>;
  register: (username: string, password: string, email: string, robot: string) => Promise<string | null>;
  logout: () => Promise<void>;
  // Account recovery: redeem a code on a new browser, or mint one for this account.
  redeemRecovery: (code: string) => Promise<string | null>;
  createRecoveryCode: () => Promise<{ code?: string; error?: string }>;
  // Email: read the address, save a new one (sends a confirmation link), send
  // the link again, confirm with the token from the link, and reset a password.
  emailStatus: () => Promise<{ email: string | null; verified: boolean; configured: boolean } | null>;
  setEmail: (email: string) => Promise<{ ok: boolean; error?: string }>;
  resendVerify: () => Promise<{ ok: boolean; error?: string }>;
  verifyEmail: (token: string) => Promise<string | null>;
  forgotPassword: (email: string) => Promise<string | null>;
  resetPassword: (token: string, password: string) => Promise<string | null>;
  // Change it from the account sheet: the current password is the proof.
  changePassword: (current: string, password: string) => Promise<string | null>;
  // Security sheet: authenticator app and passkeys.
  security: () => Promise<SecurityStatus | null>;
  startTotp: () => Promise<{ secret?: string; uri?: string; error?: string }>;
  enableTotp: (code: string) => Promise<string | null>;
  disableTotp: (password: string) => Promise<string | null>;
  addPasskey: (name: string) => Promise<string | null>;
  removePasskey: (id: string) => Promise<string | null>;
};

type AuthResponse = {
  user?: {
    username: string;
    isAdmin?: boolean;
    isVerified?: boolean;
    isPlus?: boolean;
    email?: string | null;
    emailVerified?: boolean;
  };
  twoFactor?: string;
  ticket?: string;
};

type PostResult<T> = { ok: boolean; error?: string; data?: T };

async function post<T = AuthResponse>(path: string, body: object): Promise<PostResult<T>> {
  try {
    const r = await authApiFetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify(body),
    });
    const d = await r.json().catch(() => ({}));
    if (r.ok) return { ok: true, data: d as T };
    return { ok: false, error: (d as { error?: string }).error ?? `http_${r.status}` };
  } catch {
    return { ok: false, error: 'network' };
  }
}

const accountFrom = (u: AuthResponse['user'], fallback: string): Account => ({
  username: u?.username ?? fallback,
  isAdmin: !!u?.isAdmin,
  isVerified: !!u?.isVerified,
  isPlus: !!u?.isPlus,
  email: u?.email ?? null,
  emailVerified: !!u?.emailVerified,
});

export function useAuth(): AuthApi {
  const [account, setAccount] = useState<Account>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let active = true;
    authApiFetch('/api/auth/me')
      .then((r) => (r.ok ? r.json() : { user: null }))
      .then((d: { user: Account }) => {
        if (active) setAccount(d.user ?? null);
      })
      .catch(() => {})
      .finally(() => {
        if (active) setReady(true);
      });
    return () => {
      active = false;
    };
  }, []);

  const login = useCallback(async (username: string, password: string, robot: string) => {
    const r = await post('/api/auth/login', { username, password, robot });
    if (r.ok) {
      // The password was right but the account has an authenticator app: the
      // server sends a ticket and the code step finishes the login.
      if (r.data?.twoFactor === 'totp' && r.data.ticket) {
        return { error: 'twofa_required', ticket: r.data.ticket };
      }
      setAccount(accountFrom(r.data?.user, username));
      return null;
    }
    return { error: r.error ?? 'invalid' };
  }, []);

  const loginTotp = useCallback(async (ticket: string, code: string) => {
    const r = await post('/api/auth/login/totp', { ticket, code });
    if (r.ok) {
      setAccount(accountFrom(r.data?.user, r.data?.user?.username ?? 'Player'));
      return null;
    }
    return r.error ?? 'bad_totp';
  }, []);

  const loginWithPasskey = useCallback(async (username?: string) => {
    if (!passkeysSupported()) return 'unsupported';
    try {
      const o = await post<{ challengeId: string; publicKey: PasskeyRequestOptions }>(
        '/api/auth/passkeys/login/options',
        username ? { username } : {},
      );
      if (!o.ok || !o.data) return o.error ?? 'network';
      const response = await assertPasskey(o.data.publicKey);
      const r = await post('/api/auth/passkeys/login', {
        challengeId: o.data.challengeId,
        response,
      });
      if (r.ok) {
        setAccount(accountFrom(r.data?.user, r.data?.user?.username ?? 'Player'));
        return null;
      }
      return r.error ?? 'invalid';
    } catch (err) {
      return err instanceof Error && (err.name === 'NotAllowedError' || err.name === 'AbortError')
        ? 'cancelled'
        : 'failed';
    }
  }, []);

  const register = useCallback(async (username: string, password: string, email: string, robot: string) => {
    const r = await post('/api/auth/register', { username, password, email: email || undefined, robot });
    if (r.ok) {
      setAccount(accountFrom(r.data?.user, username));
      return null;
    }
    return r.error ?? 'failed';
  }, []);

  const logout = useCallback(async () => {
    await post('/api/auth/logout', {});
    setAccount(null);
  }, []);

  const redeemRecovery = useCallback(async (code: string) => {
    const r = await post('/api/auth/recovery/redeem', { code });
    if (r.ok) {
      setAccount(accountFrom(r.data?.user, 'Player'));
      return null;
    }
    return r.error ?? 'invalid';
  }, []);

  const createRecoveryCode = useCallback(async () => {
    const r = await post<{ code?: string }>('/api/auth/recovery/code', {});
    if (r.ok && r.data?.code) return { code: r.data.code };
    return { error: r.error ?? 'failed' };
  }, []);

  const emailStatus = useCallback(async () => {
    try {
      const r = await authApiFetch('/api/auth/email');
      if (!r.ok) return null;
      return (await r.json()) as { email: string | null; verified: boolean; configured: boolean };
    } catch {
      return null;
    }
  }, []);

  // The address is stored even when delivery fails, so the player can retry
  // without typing it again; `error: 'mail_failed'` tells the sheet what happened.
  const setEmail = useCallback(async (email: string) => {
    const r = await post<{ sent?: boolean; email?: string }>('/api/auth/email', { email });
    if (!r.ok) return { ok: false, error: r.error };
    setAccount((a) => (a ? { ...a, email, emailVerified: false } : a));
    return r.data?.sent ? { ok: true } : { ok: true, error: 'mail_failed' };
  }, []);

  const resendVerify = useCallback(async () => {
    const r = await post<{ sent?: boolean }>('/api/auth/email/resend', {});
    if (!r.ok) return { ok: false, error: r.error };
    return r.data?.sent ? { ok: true } : { ok: true, error: 'mail_failed' };
  }, []);

  // A confirmed link can belong to another browser, so this works signed out.
  const verifyEmail = useCallback(async (token: string) => {
    const r = await post('/api/auth/email/verify', { token });
    if (r.ok) {
      setAccount((a) => (a ? { ...a, emailVerified: true } : a));
      return null;
    }
    return r.error ?? 'bad_token';
  }, []);

  const forgotPassword = useCallback(async (email: string) => {
    const r = await post('/api/auth/email/forgot', { email });
    return r.ok ? null : (r.error ?? 'failed');
  }, []);

  const resetPassword = useCallback(async (token: string, password: string) => {
    const r = await post('/api/auth/email/reset', { token, password });
    if (r.ok) {
      // Every session was revoked server-side, including this one.
      setAccount(null);
      return null;
    }
    return r.error ?? 'failed';
  }, []);

  // The server mints a fresh session for this browser and signs out the rest.
  const changePassword = useCallback(async (current: string, password: string) => {
    const r = await post('/api/auth/password', { current, password });
    return r.ok ? null : (r.error ?? 'failed');
  }, []);

  const security = useCallback(async () => {
    try {
      const r = await authApiFetch('/api/auth/security');
      if (!r.ok) return null;
      return (await r.json()) as SecurityStatus;
    } catch {
      return null;
    }
  }, []);

  const startTotp = useCallback(async () => {
    const r = await post<{ secret?: string; uri?: string }>('/api/auth/totp/setup', {});
    if (r.ok && r.data?.secret) return { secret: r.data.secret, uri: r.data.uri };
    return { error: r.error ?? 'failed' };
  }, []);

  const enableTotp = useCallback(async (code: string) => {
    const r = await post('/api/auth/totp/enable', { code });
    return r.ok ? null : (r.error ?? 'failed');
  }, []);

  const disableTotp = useCallback(async (password: string) => {
    const r = await post('/api/auth/totp/disable', { password });
    return r.ok ? null : (r.error ?? 'failed');
  }, []);

  const addPasskey = useCallback(async (name: string) => {
    if (!passkeysSupported()) return 'unsupported';
    try {
      const o = await post<{ challengeId: string; publicKey: PasskeyCreationOptions }>(
        '/api/auth/passkeys/options',
        {},
      );
      if (!o.ok || !o.data) return o.error ?? 'network';
      const response = await registerPasskey(o.data.publicKey);
      const r = await post('/api/auth/passkeys', {
        challengeId: o.data.challengeId,
        response,
        name,
      });
      return r.ok ? null : (r.error ?? 'failed');
    } catch (err) {
      return err instanceof Error && (err.name === 'NotAllowedError' || err.name === 'AbortError')
        ? 'cancelled'
        : 'failed';
    }
  }, []);

  const removePasskey = useCallback(async (id: string) => {
    try {
      const r = await authApiFetch(`/api/auth/passkeys/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        credentials: 'same-origin',
      });
      if (r.ok) return null;
      const d = (await r.json().catch(() => ({}))) as { error?: string };
      return d.error ?? `http_${r.status}`;
    } catch {
      return 'network';
    }
  }, []);

  return {
    account,
    ready,
    passkeysSupported: passkeysSupported(),
    login,
    loginTotp,
    loginWithPasskey,
    register,
    logout,
    redeemRecovery,
    createRecoveryCode,
    emailStatus,
    setEmail,
    resendVerify,
    verifyEmail,
    forgotPassword,
    resetPassword,
    changePassword,
    security,
    startTotp,
    enableTotp,
    disableTotp,
    addPasskey,
    removePasskey,
  };
}

// Server error code → which field it belongs to + the message. Anything not
// field-specific (wrong password, rate limit, network) shows as a form alert.
type ErrField = 'username' | 'password' | 'email' | 'code' | 'otp';

const ERRORS: Record<string, { field?: ErrField; text: string }> = {
  bad_username: { field: 'username', text: 'Use 3–20 letters, numbers, or underscores.' },
  bad_password: { field: 'password', text: 'Use at least 6 characters.' },
  taken: { field: 'username', text: 'That username is taken.' },
  reserved: { field: 'username', text: 'That username is reserved. Pick another.' },
  profane: { field: 'username', text: 'That username isn’t allowed. Pick another.' },
  bad_code: { field: 'code', text: 'A recovery code is 16 letters and numbers (groups of 4).' },
  bad_email: { field: 'email', text: 'That doesn’t look like an email address.' },
  no_email: { field: 'email', text: 'Add an email address first.' },
  mail_failed: { text: 'The email could not be sent right now. Try again in a little while.' },
  bad_token: { text: 'That link is invalid or has expired. Ask for a new one.' },
  banned: { text: 'This account has been banned. Contact staff if you think this is a mistake.' },
  invalid: { text: 'Wrong username or password.' },
  twofa_required: { text: 'Enter the code from your authenticator app.' },
  bad_totp: { field: 'otp', text: 'That code did not work. Use the current code from your app.' },
  twofa_expired: { text: 'That took too long. Log in again.' },
  cancelled: { text: 'Passkey cancelled.' },
  unsupported: { text: 'This browser cannot use passkeys.' },
  challenge_expired: { text: 'That request timed out. Try again.' },
  exists: { text: 'That passkey is already added.' },
  failed: { text: 'The passkey did not work. Try again.' },
  bad_response: { text: 'The passkey response was not understood. Try again.' },
  bad_challenge: { text: 'The passkey request did not match. Try again.' },
  bad_signature: { text: 'The passkey could not be verified.' },
  rate_limited: { text: 'Too many attempts. Wait a minute and try again.' },
  robot_required: { text: 'Verify that you’re not a robot first.' },
  robot_expired: { text: 'That check timed out. Verify again.' },
  robot_failed: { text: 'The robot check didn’t pass. Try again.' },
  network: { text: 'Network error. Check your connection and try again.' },
};

// Mirrors server/auth.ts (the server stays authoritative).
const USERNAME_RE = /^[a-zA-Z0-9_]{3,20}$/;
type FieldErrors = { username?: string; password?: string; email?: string; code?: string; otp?: string };
type LoginMode = 'login' | 'register' | 'recover';

const codeChars = (s: string): string => s.toUpperCase().replace(/[^A-Z0-9]/g, '');

function validate(
  mode: LoginMode,
  username: string,
  password: string,
  email: string,
  code: string,
): FieldErrors {
  const e: FieldErrors = {};
  if (mode === 'recover') {
    if (codeChars(code).length !== 16) e.code = 'Enter the 16-character recovery code.';
    return e;
  }
  const u = username.trim();
  if (!u) e.username = 'Enter a username.';
  else if (mode === 'register' && !USERNAME_RE.test(u)) e.username = 'Use 3–20 letters, numbers, or underscores.';
  if (!password) e.password = 'Enter a password.';
  else if (mode === 'register' && password.length < 6) e.password = 'Use at least 6 characters.';
  if (mode === 'register' && email.trim() && !/^\S+@\S+\.\S+$/.test(email.trim())) e.email = 'That doesn’t look like an email address.';
  return e;
}

const MODE_LABEL: Record<LoginMode, string> = {
  register: 'Create account',
  login: 'Log in',
  recover: 'Recover',
};

// Login / Register / Recover sheet. `mode` is the initial tab. Deck ModalShell
// (fixed: it opens over the lobby root and over onboarding) with the modes as a
// tab row under the title; Escape / backdrop / "Stay a guest" all dismiss.
// Recovery needs no email or password — it swaps a secret code for a session on
// this browser.
export function LoginModal({
  auth,
  onClose,
  initialMode = 'register',
}: {
  auth: AuthApi;
  onClose: () => void;
  initialMode?: LoginMode;
}) {
  const [mode, setMode] = useState<LoginMode>(initialMode);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [showPw, setShowPw] = useState(false);
  const [touched, setTouched] = useState<Partial<Record<keyof FieldErrors, boolean>>>({});
  const [serverErr, setServerErr] = useState<{ field?: ErrField; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  // Set when the password checked out but the account has an authenticator app:
  // the value is the server's short-lived ticket for the code step.
  const [twoFactor, setTwoFactor] = useState<string | null>(null);
  const [otp, setOtp] = useState('');
  // Robot-check ticket (register spends it, login keeps it for the session's
  // attempts) and a key that forces the widget to run a fresh challenge.
  const [ticket, setTicket] = useState<string | null>(null);
  const [robotKey, setRobotKey] = useState(0);
  // "Forgot password?": swaps the form for an email field that asks the server
  // to mail a reset link. The answer is the same for any address.
  const [resetFlow, setResetFlow] = useState(false);
  const [resetEmail, setResetEmail] = useState('');
  const [resetSent, setResetSent] = useState<string | null>(null);
  const formId = useId();
  const formRef = useRef<HTMLFormElement>(null);

  const errors = validate(mode, username, password, email, code);
  const shown = (k: keyof FieldErrors): string | null =>
    (touched[k] ? errors[k] : undefined) ??
    (serverErr?.field === k ? serverErr.text : undefined) ??
    null;
  const touch = (k: keyof FieldErrors) => setTouched((t) => (t[k] ? t : { ...t, [k]: true }));

  const submit = async (close: () => void) => {
    if (busy) return;
    if (resetFlow) {
      if (resetSent) return;
      const value = resetEmail.trim();
      if (!/^\S+@\S+\.\S+$/.test(value)) {
        setServerErr({ field: 'email', text: 'Enter the email on your account.' });
        return;
      }
      setBusy(true);
      setServerErr(null);
      const failure = await auth.forgotPassword(value);
      setBusy(false);
      if (failure) {
        setServerErr(ERRORS[failure] ?? { text: 'Something went wrong. Try again.' });
        return;
      }
      setResetSent(value);
      return;
    }
    // Step 2: the password already checked out, only the code is left.
    if (twoFactor) {
      if (!/^\d{6}$/.test(otp.replace(/\s+/g, ''))) {
        setServerErr({ field: 'otp', text: 'Enter the 6-digit code.' });
        return;
      }
      setBusy(true);
      setServerErr(null);
      const failure = await auth.loginTotp(twoFactor, otp);
      setBusy(false);
      if (!failure) {
        close();
        return;
      }
      if (failure === 'twofa_expired') {
        setTwoFactor(null);
        setOtp('');
      }
      const e = ERRORS[failure] ?? { text: 'Something went wrong. Try again.' };
      setServerErr(e);
      if (e.field) formRef.current?.querySelector<HTMLInputElement>(`[name="${e.field}"]`)?.focus();
      return;
    }
    setTouched({ username: true, password: true, email: true, code: true });
    const bad = (['username', 'password', 'email', 'code'] as const).find((k) => errors[k]);
    if (bad) {
      formRef.current?.querySelector<HTMLInputElement>(`[name="${bad}"]`)?.focus();
      return;
    }
    if (mode !== 'recover' && !resetFlow && !ticket) {
      setServerErr({ text: 'Verify that you’re not a robot first.' });
      return;
    }
    setBusy(true);
    setServerErr(null);
    const failure =
      mode === 'recover'
        ? await auth.redeemRecovery(code)
        : mode === 'login'
          ? await auth.login(username.trim(), password, ticket ?? '')
          : await auth.register(username.trim(), password, email.trim(), ticket ?? '');
    setBusy(false);
    // The two-factor answer is an object too, so only that exact answer may take
    // the code step below. A wrong password comes back the same way — matching
    // on "is an object" swallowed it and left the form with no message at all.
    if (failure && typeof failure === 'object' && failure.error === 'twofa_required') {
      if (!failure.ticket) {
        // No ticket to finish with: say why instead of showing a dead form.
        setTwoFactor(null);
        setServerErr(ERRORS.twofa_expired);
        return;
      }
      setTwoFactor(failure.ticket);
      setOtp('');
      setServerErr(null);
      return;
    }
    const errCode: string | null = !failure ? null : typeof failure === 'string' ? failure : failure.error;
    if (errCode) {
      // An expired or spent check can't be reused: run a fresh one.
      if (errCode.startsWith('robot_')) {
        setTicket(null);
        setRobotKey((k) => k + 1);
      }
      const e = ERRORS[errCode] ?? { text: 'Something went wrong. Try again.' };
      setServerErr(e);
      if (e.field) formRef.current?.querySelector<HTMLInputElement>(`[name="${e.field}"]`)?.focus();
    } else close();
  };

  const formLevelErr = serverErr && !serverErr.field ? serverErr.text : null;
  const register = mode === 'register';

  return (
    <ModalShell
      title='Account'
      onClose={onClose}
      fixed
      z='z-[70]'
      size='sm'
      header={
        <div role='tablist' aria-label='Account mode' className='-mx-2 -mt-1 -mb-3 flex'>
          {(['register', 'login', 'recover'] as const).map((m) => (
            <DeckTab
              key={m}
              active={mode === m}
              onClick={() => {
                setMode(m);
                setServerErr(null);
                setTouched({});
                setTicket(null);
                setResetFlow(false);
                setResetSent(null);
                setRobotKey((k) => k + 1);
              }}
            >
              {MODE_LABEL[m]}
            </DeckTab>
          ))}
        </div>
      }
      footer={({ close }) => (
        <>
          <TextButton onClick={close} sound='uiBack'>
            Stay a guest
          </TextButton>
          {!(resetFlow && resetSent) && (
            <DeckButton
              type='submit'
              form={formId}
              onClick={() => void submit(close)}
              disabled={busy}
              solid
              accent='emerald'
              center
            >
              {busy
                ? 'Working…'
                : resetFlow
                  ? 'Send reset link'
                  : twoFactor
                    ? 'Verify'
                    : mode === 'recover'
                      ? 'Recover progress'
                      : register
                        ? 'Create account'
                        : 'Log in'}
            </DeckButton>
          )}
        </>
      )}
    >
      {({ close }) => (
        <form
          id={formId}
          ref={formRef}
          noValidate
          className='flex flex-col gap-4'
          onSubmit={(e) => {
            e.preventDefault();
          }}
          onKeyDown={(e) => {
            // Enter in a field submits (the footer button owns click).
            if (e.key === 'Enter' && (e.target as HTMLElement).tagName === 'INPUT') {
              e.preventDefault();
              void submit(close);
            }
          }}
        >
          {resetFlow ? (
            <div className='flex flex-col gap-4'>
              {resetSent ? (
                <>
                  <p className='font-sans border-b border-white/[0.07] pb-4 text-[12px] leading-relaxed text-white/65'>
                    If an account uses <span className='text-white/85'>{resetSent}</span>, a reset link is on its
                    way. The link works once and expires in 30 minutes. Check the spam folder too.
                  </p>
                  <TextButton onClick={() => setResetFlow(false)}>Back to log in</TextButton>
                </>
              ) : (
                <>
                  <p className='font-sans border-b border-white/[0.07] pb-4 text-[12px] leading-relaxed text-white/65'>
                    Enter the email on your account. We send a link that lets you choose a new password.
                  </p>
                  <Field label='Email' error={serverErr?.field === 'email' ? serverErr.text : undefined}>
                    {(p) => (
                      <input
                        {...p}
                        name='email'
                        type='email'
                        autoFocus
                        value={resetEmail}
                        onChange={(e) => {
                          setResetEmail(e.target.value);
                          if (serverErr?.field === 'email') setServerErr(null);
                        }}
                        autoComplete='email'
                        className='deck-input'
                      />
                    )}
                  </Field>
                  <TextButton onClick={() => setResetFlow(false)}>Back to log in</TextButton>
                </>
              )}
            </div>
          ) : twoFactor ? (
            <div className='flex flex-col gap-4'>
              <p className='font-sans border-b border-white/[0.07] pb-4 text-[12px] leading-relaxed text-white/65'>
                Enter the 6-digit code from your authenticator app to finish signing in.
              </p>
              <Field label='Code' error={shown('otp')} hint='6 digits, refreshed every 30 seconds'>
                {(p) => (
                  <input
                    {...p}
                    name='otp'
                    autoFocus
                    value={otp}
                    onChange={(e) => {
                      setOtp(e.target.value.replace(/\D/g, '').slice(0, 6));
                      if (serverErr?.field === 'otp') setServerErr(null);
                    }}
                    inputMode='numeric'
                    autoComplete='one-time-code'
                    maxLength={6}
                    placeholder='123456'
                    className='deck-input font-mono tracking-[0.3em]'
                  />
                )}
              </Field>
              <TextButton
                onClick={() => {
                  setTwoFactor(null);
                  setOtp('');
                  setServerErr(null);
                }}
              >
                Use the password instead
              </TextButton>
            </div>
          ) : mode === 'recover' ? (
            <p className='font-sans border-b border-white/[0.07] pb-4 text-[12px] leading-relaxed text-white/65'>
              Enter a recovery code to sign this browser back into your account — your XP, levels, credits,
              cosmetics and ranked standing come back with it. No email or password needed.
            </p>
          ) : register ? (
            <ul className='flex flex-col gap-1.5 border-b border-white/[0.07] pb-4'>
              <li className='pn-perk'>Keep your XP, levels, credits and cosmetics on any device</li>
              <li className='pn-perk'>Appear on the leaderboards and play Ranked Duel</li>
            </ul>
          ) : (
            <p className='font-sans border-b border-white/[0.07] pb-4 text-[12px] leading-relaxed text-white/65'>
              Log in to pick up your progress on any device.
            </p>
          )}

          {/* Form-level errors sit at the top of the sheet, above the fields:
              at the bottom they fell below the passkey block and out of sight
              on a short window. */}
          {formLevelErr && (
            <div
              role='alert'
              className='clip-deck-sm border border-rose-400/40 bg-rose-500/10 px-3 py-2 text-[12px] text-rose-200'
            >
              {formLevelErr}
            </div>
          )}

          {mode !== 'recover' && (
            <>
              <Field label='Username' error={shown('username')} hint={register ? '3–20 letters, numbers or _' : undefined}>
                {(p) => (
                  <input
                    {...p}
                    name='username'
                    autoFocus
                    value={username}
                    onChange={(e) => {
                      setUsername(e.target.value);
                      if (serverErr?.field === 'username') setServerErr(null);
                    }}
                    onBlur={() => username && touch('username')}
                    maxLength={20}
                    autoComplete='username'
                    autoCapitalize='off'
                    spellCheck={false}
                    className='deck-input'
                  />
                )}
              </Field>

              <Field label='Password' error={shown('password')} hint={register ? 'At least 6 characters' : undefined}>
                {(p) => (
                  <div className='relative'>
                    <input
                      {...p}
                      name='password'
                      type={showPw ? 'text' : 'password'}
                      value={password}
                      onChange={(e) => {
                        setPassword(e.target.value);
                        if (serverErr?.field === 'password') setServerErr(null);
                      }}
                      onBlur={() => password && touch('password')}
                      maxLength={200}
                      autoComplete={register ? 'new-password' : 'current-password'}
                      className='deck-input pr-16'
                    />
                    <button
                      type='button'
                      onClick={() => setShowPw((v) => !v)}
                      aria-pressed={showPw}
                      className='absolute inset-y-0 right-0 px-3 font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-white/45 transition hover:text-white/85'
                    >
                      {showPw ? 'Hide' : 'Show'}
                    </button>
                  </div>
                )}
              </Field>

              {mode === 'login' && (
                <TextButton
                  onClick={() => {
                    setResetFlow(true);
                    setResetSent(null);
                    setServerErr(null);
                  }}
                >
                  Forgot password?
                </TextButton>
              )}
            </>
          )}

          {mode === 'recover' && (
            <Field label='Recovery code' error={shown('code')} hint='XXXX-XXXX-XXXX-XXXX'>
              {(p) => (
                <input
                  {...p}
                  name='code'
                  autoFocus
                  value={code}
                  onChange={(e) => {
                    setCode(e.target.value.toUpperCase());
                    if (serverErr?.field === 'code') setServerErr(null);
                  }}
                  onBlur={() => code && touch('code')}
                  maxLength={24}
                  autoComplete='off'
                  autoCapitalize='characters'
                  spellCheck={false}
                  placeholder='ABCD-EFGH-JKLM-NPQR'
                  className='deck-input font-mono tracking-[0.12em]'
                />
              )}
            </Field>
          )}

          {register && (
            <Field label='Email' optional error={shown('email')} hint='Only used for password recovery'>
              {(p) => (
                <input
                  {...p}
                  name='email'
                  type='email'
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  onBlur={() => email && touch('email')}
                  autoComplete='email'
                  className='deck-input'
                />
              )}
            </Field>
          )}

          {!twoFactor && !resetFlow && mode !== 'recover' && (
            <RobotCheck key={`${mode}-${robotKey}`} onVerify={setTicket} disabled={busy} />
          )}

          {!twoFactor && mode === 'login' && auth.passkeysSupported && (
            <div className='flex flex-col gap-2 border-t border-white/[0.07] pt-4'>
              <button
                type='button'
                disabled={busy}
                onClick={async () => {
                  if (busy) return;
                  setBusy(true);
                  setServerErr(null);
                  const failure = await auth.loginWithPasskey(username.trim() || undefined);
                  setBusy(false);
                  if (!failure) close();
                  else setServerErr(ERRORS[failure] ?? { text: 'The passkey did not work. Try again.' });
                }}
                className='clip-deck-sm w-full border border-white/15 bg-black/40 px-3 py-2 font-display text-[12px] font-semibold uppercase tracking-[0.08em] text-white/75 transition hover:border-cyan-300/60 hover:text-cyan-100 disabled:opacity-50'
              >
                Sign in with a passkey
              </button>
              <p className='font-sans text-[11px] leading-relaxed text-white/45'>
                No password. Uses Face ID, Touch ID, Windows Hello or a security key.
              </p>
            </div>
          )}

        </form>
      )}
    </ModalShell>
  );
}

// Account recovery code sheet. Generating a new code revokes the old one; the
// code is shown once (the server only stores its hash), so this is the moment to
// copy it. Anyone with it can sign in as you — treat it like a password.
export function RecoveryCodeModal({ auth, onClose }: { auth: AuthApi; onClose: () => void }) {
  const [code, setCode] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const create = async () => {
    if (busy) return;
    setBusy(true);
    setErr(null);
    const r = await auth.createRecoveryCode();
    setBusy(false);
    if (r.code) {
      setCode(r.code);
      setCopied(false);
    } else setErr(r.error === 'rate_limited' ? 'Too many requests — wait a minute.' : 'Could not create a code. Try again.');
  };

  const copy = async () => {
    if (!code) return;
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  return (
    <ModalShell
      title='Recovery code'
      onClose={onClose}
      size='sm'
      footer={({ close }) => (
        <>
          <TextButton onClick={close} sound='uiBack'>
            Close
          </TextButton>
          <DeckButton onClick={() => void create()} solid accent='emerald' center disabled={busy}>
            {busy ? 'Working…' : code ? 'Replace code' : 'Generate code'}
          </DeckButton>
        </>
      )}
    >
      <p className='font-sans text-[12px] leading-relaxed text-white/65'>
        A recovery code signs you back into this account on any browser — no email or password. Keep it
        somewhere safe: anyone who has it can sign in as you.
      </p>
      {code ? (
        <div className='flex flex-col gap-2'>
          <div className='deck-label'>Your new code (shown once)</div>
          <div className='flex items-center gap-2'>
            <input
              readOnly
              value={code}
              aria-label='Recovery code'
              onFocus={(e) => e.currentTarget.select()}
              className='deck-input min-w-0 flex-1 font-mono tracking-[0.12em]'
            />
            <DeckButton onClick={() => void copy()} size='sm' center sound='uiConfirm'>
              {copied ? 'Copied' : 'Copy'}
            </DeckButton>
          </div>
          <p className='font-sans text-[11px] text-white/45'>
            Replacing it later cancels this one. Signing in with it does not change your password.
          </p>
        </div>
      ) : (
        <p className='font-sans text-[12px] text-white/45'>
          Generating a code replaces any earlier one. You can make a new one at any time.
        </p>
      )}
      {err && (
        <div role='alert' className='clip-deck-sm border border-rose-400/40 bg-rose-500/10 px-3 py-2 text-[12px] text-rose-200'>
          {err}
        </div>
      )}
    </ModalShell>
  );
}

// The account email sheet. Two jobs:
//   • manage — show the address, save/change it, send the confirmation link;
//   • confirm — opened from /?verify=<token>, posts the token and reports it.
// Confirmation needs no session (the token is the secret), so a link opened on
// another browser still works.
export function EmailModal({
  auth,
  onClose,
  token = null,
}: {
  auth: AuthApi;
  onClose: () => void;
  token?: string | null;
}) {
  const [status, setStatus] = useState<{ email: string | null; verified: boolean; configured: boolean } | null>(
    null,
  );
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<'working' | 'ok' | 'failed' | null>(token ? 'working' : null);
  // Destructured so the effect depends on the stable callbacks, not on the
  // fresh `auth` object literal useAuth returns on every render.
  const { emailStatus, verifyEmail } = auth;

  useEffect(() => {
    if (token) {
      void verifyEmail(token).then((failure) => setConfirming(failure ? 'failed' : 'ok'));
      return;
    }
    let active = true;
    void emailStatus().then((s) => {
      if (!active) return;
      setStatus(s);
      if (s?.email) setEmail(s.email);
    });
    return () => {
      active = false;
    };
  }, [token, emailStatus, verifyEmail]);

  const save = async () => {
    if (busy) return;
    const value = email.trim();
    if (!/^\S+@\S+\.\S+$/.test(value)) {
      setErr('Enter an email address, like you@example.com.');
      return;
    }
    setBusy(true);
    setErr(null);
    setNote(null);
    const r = await auth.setEmail(value);
    setBusy(false);
    if (!r.ok) {
      setErr(
        r.error === 'rate_limited'
          ? 'Too many requests. Wait a few minutes and try again.'
          : 'That address was not accepted. Try another one.',
      );
      return;
    }
    setStatus({ email: value, verified: false, configured: status?.configured ?? true });
    setNote(
      r.error === 'mail_failed'
        ? 'Saved, but the email could not be sent right now. Use “Send the link again” in a moment.'
        : 'Check the inbox for that address. The link confirms it and expires in 24 hours.',
    );
  };

  const resend = async () => {
    if (busy) return;
    setBusy(true);
    setErr(null);
    setNote(null);
    const r = await auth.resendVerify();
    setBusy(false);
    if (!r.ok) {
      setErr(r.error === 'rate_limited' ? 'Too many requests. Wait a few minutes.' : 'Could not send the link. Try again.');
      return;
    }
    setNote(
      r.error === 'mail_failed'
        ? 'The email could not be sent right now. Try again in a moment.'
        : 'A new link is on its way. Only the newest link works.',
    );
  };

  return (
    <ModalShell
      title='Email'
      onClose={onClose}
      size='sm'
      footer={({ close }) =>
        token ? (
          <TextButton onClick={close} sound='uiBack'>
            Close
          </TextButton>
        ) : (
          <>
            <TextButton onClick={close} sound='uiBack'>
              Close
            </TextButton>
            <DeckButton onClick={() => void save()} solid accent='emerald' center disabled={busy}>
              {busy ? 'Sending…' : 'Save and send link'}
            </DeckButton>
          </>
        )
      }
    >
      {confirming ? (
        <p className='font-sans text-[12px] leading-relaxed text-white/65'>
          {confirming === 'working'
            ? 'Checking your link…'
            : confirming === 'ok'
              ? 'Your email is confirmed. Password reset is now available for this account.'
              : 'That link is invalid or has expired. Sign in, open Account → Email, and send a new link.'}
        </p>
      ) : (
        <>
          <p className='font-sans text-[12px] leading-relaxed text-white/65'>
            An email address lets you reset a forgotten password. Lined sends a link to confirm it. We do not
            send newsletters or share the address.
          </p>
          {status?.email && (
            <div className='flex flex-wrap items-center justify-between gap-2 border-y border-white/[0.07] py-3'>
              <span className='min-w-0 break-all font-mono text-[12px] text-white/85'>{status.email}</span>
              <span
                className={`shrink-0 font-mono text-[10px] font-semibold uppercase tracking-[0.14em] ${
                  status.verified ? 'text-emerald-300' : 'text-amber-200/80'
                }`}
              >
                {status.verified ? 'Confirmed' : 'Not confirmed'}
              </span>
            </div>
          )}
          <Field label='Email' error={err ?? undefined} hint='Used for password reset only'>
            {(p) => (
              <input
                {...p}
                name='email'
                type='email'
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value);
                  setErr(null);
                }}
                maxLength={200}
                autoComplete='email'
                className='deck-input'
              />
            )}
          </Field>
          {note && (
            <div
              role='status'
              className='clip-deck-sm border border-emerald-400/30 bg-emerald-500/10 px-3 py-2 text-[12px] text-emerald-100'
            >
              {note}
            </div>
          )}
          {status?.email && !status.verified && (
            <TextButton onClick={() => void resend()}>
              Send the link again
            </TextButton>
          )}
          {status && !status.configured && (
            <p className='font-sans text-[11px] leading-relaxed text-amber-200/80'>
              Email sending is not set up on this server yet, so the link cannot be delivered.
            </p>
          )}
        </>
      )}
    </ModalShell>
  );
}

// Opened from /?reset=<token>. Choosing a password spends the token and signs
// out every device (including this one), so the next step is a fresh login.
export function ResetPasswordModal({
  auth,
  token,
  onClose,
}: {
  auth: AuthApi;
  token: string;
  onClose: () => void;
}) {
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [showPw, setShowPw] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const save = async () => {
    if (busy) return;
    if (password.length < 6) {
      setErr('Use at least 6 characters.');
      return;
    }
    if (password !== confirm) {
      setErr('The two passwords do not match.');
      return;
    }
    setBusy(true);
    setErr(null);
    const failure = await auth.resetPassword(token, password);
    setBusy(false);
    if (!failure) {
      setDone(true);
      return;
    }
    setErr(ERRORS[failure]?.text ?? 'That did not work. Try again.');
  };

  return (
    <ModalShell
      title='New password'
      onClose={onClose}
      size='sm'
      footer={({ close }) => (
        <>
          <TextButton onClick={close} sound='uiBack'>
            Close
          </TextButton>
          {!done && (
            <DeckButton onClick={() => void save()} solid accent='emerald' center disabled={busy}>
              {busy ? 'Saving…' : 'Set password'}
            </DeckButton>
          )}
        </>
      )}
    >
      {done ? (
        <p className='font-sans text-[12px] leading-relaxed text-white/65'>
          Your password is changed, and every device was signed out. Close this and log in with the new
          password.
        </p>
      ) : (
        <>
          <p className='font-sans text-[12px] leading-relaxed text-white/65'>
            Choose a new password for your account. This link works once, and setting the password signs out
            every other device.
          </p>
          <Field label='New password' hint='At least 6 characters'>
            {(p) => (
              <div className='relative'>
                <input
                  {...p}
                  name='new-password'
                  type={showPw ? 'text' : 'password'}
                  autoFocus
                  value={password}
                  onChange={(e) => {
                    setPassword(e.target.value);
                    setErr(null);
                  }}
                  maxLength={200}
                  autoComplete='new-password'
                  className='deck-input pr-16'
                />
                <button
                  type='button'
                  onClick={() => setShowPw((v) => !v)}
                  aria-pressed={showPw}
                  className='absolute inset-y-0 right-0 px-3 font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-white/45 transition hover:text-white/85'
                >
                  {showPw ? 'Hide' : 'Show'}
                </button>
              </div>
            )}
          </Field>
          <Field label='Repeat password'>
            {(p) => (
              <input
                {...p}
                name='confirm-password'
                type={showPw ? 'text' : 'password'}
                value={confirm}
                onChange={(e) => {
                  setConfirm(e.target.value);
                  setErr(null);
                }}
                maxLength={200}
                autoComplete='new-password'
                className='deck-input'
              />
            )}
          </Field>
          {err && (
            <div
              role='alert'
              className='clip-deck-sm border border-rose-400/40 bg-rose-500/10 px-3 py-2 text-[12px] text-rose-200'
            >
              {err}
            </div>
          )}
        </>
      )}
    </ModalShell>
  );
}

// Opened from Account → Password. The current password is the proof, so a
// borrowed session cannot lock the owner out. A successful change keeps this
// browser signed in and signs out every other device.
export function PasswordModal({ auth, onClose }: { auth: AuthApi; onClose: () => void }) {
  const [current, setCurrent] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [showPw, setShowPw] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const save = async () => {
    if (busy) return;
    if (password.length < 6) {
      setErr('Use at least 6 characters.');
      return;
    }
    if (password !== confirm) {
      setErr('The two passwords do not match.');
      return;
    }
    setBusy(true);
    setErr(null);
    const failure = await auth.changePassword(current, password);
    setBusy(false);
    if (!failure) {
      setDone(true);
      return;
    }
    setErr(
      failure === 'wrong_password'
        ? 'That is not your current password.'
        : failure === 'rate_limited'
          ? 'Too many changes. Wait a minute and try again.'
          : failure === 'login_required'
            ? 'Sign in again to change your password.'
            : 'That did not work. Try again.',
    );
  };

  return (
    <ModalShell
      title='Password'
      onClose={onClose}
      size='sm'
      footer={({ close }) => (
        <>
          <TextButton onClick={close} sound='uiBack'>
            Close
          </TextButton>
          {!done && (
            <DeckButton onClick={() => void save()} solid accent='emerald' center disabled={busy}>
              {busy ? 'Saving…' : 'Set password'}
            </DeckButton>
          )}
        </>
      )}
    >
      {done ? (
        <p className='font-sans text-[12px] leading-relaxed text-white/65'>
          Your password is changed. This browser stays signed in; every other device was signed out.
        </p>
      ) : (
        <>
          <p className='font-sans text-[12px] leading-relaxed text-white/65'>
            Set a new password for this account. Other devices are signed out. If you do not know the
            current one, close this and use “Forgot password?” on the login sheet to get an emailed link.
          </p>
          <Field label='Current password'>
            {(p) => (
              <input
                {...p}
                name='current-password'
                type='password'
                autoFocus
                value={current}
                onChange={(e) => {
                  setCurrent(e.target.value);
                  setErr(null);
                }}
                maxLength={200}
                autoComplete='current-password'
                className='deck-input'
              />
            )}
          </Field>
          <Field label='New password' hint='At least 6 characters'>
            {(p) => (
              <div className='relative'>
                <input
                  {...p}
                  name='new-password'
                  type={showPw ? 'text' : 'password'}
                  value={password}
                  onChange={(e) => {
                    setPassword(e.target.value);
                    setErr(null);
                  }}
                  maxLength={200}
                  autoComplete='new-password'
                  className='deck-input pr-16'
                />
                <button
                  type='button'
                  onClick={() => setShowPw((v) => !v)}
                  aria-pressed={showPw}
                  className='absolute inset-y-0 right-0 px-3 font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-white/45 transition hover:text-white/85'
                >
                  {showPw ? 'Hide' : 'Show'}
                </button>
              </div>
            )}
          </Field>
          <Field label='Repeat password'>
            {(p) => (
              <input
                {...p}
                name='confirm-password'
                type={showPw ? 'text' : 'password'}
                value={confirm}
                onChange={(e) => {
                  setConfirm(e.target.value);
                  setErr(null);
                }}
                maxLength={200}
                autoComplete='new-password'
                className='deck-input'
              />
            )}
          </Field>
          {err && (
            <div
              role='alert'
              className='clip-deck-sm border border-rose-400/40 bg-rose-500/10 px-3 py-2 text-[12px] text-rose-200'
            >
              {err}
            </div>
          )}
        </>
      )}
    </ModalShell>
  );
}
