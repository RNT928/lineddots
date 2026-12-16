// Admin → Update: which build the container serves now, which build the release
// feed carries, and a button that asks the supervisor to look right away instead
// of at its next five-minute tick. The supervisor warms the new build behind the
// same proxy before it takes traffic, so an open match finishes on the build it
// started on. Reads and the nudge both go through server/admin.ts, which owns
// the release-feed cache and the supervisor token.
import { useEffect, useState } from 'react';
import { apiFetch } from '../backend';
import { getJSON } from './api';
import { Banner, Plate, type Msg } from './ui';
import { ago } from './format';

type UpdateInfo = {
  running: string; // commit the supervisor serves, or '' when it cannot say
  latest: string; // newest published build, or ''
  updating: boolean; // a swap is warming up right now
  selfUpdate: boolean; // automatic release polling is on
  supervisor: boolean; // this container runs the supervisor
  checkedAt: number;
};

type FleetInfo = {
  id: string;
  online: boolean;
  running: string;
  latest: string; // newest published build for this service's image, or ''
  updating: boolean;
  selfUpdate: boolean;
};

const sha = (value: string): string => (/^[0-9a-f]{7,40}$/i.test(value) ? value.slice(0, 12) : '');

// Read the reason too: a 503 carries why the supervisor refused (`self_update_off`
// when self-update is off).
async function postUpdate(): Promise<{ ok: boolean; updating: boolean; error?: string } | null> {
  try {
    const r = await apiFetch('/api/admin/update', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: '{}',
    });
    const body = (await r.json().catch(() => ({}))) as { ok?: unknown; updating?: unknown; error?: unknown };
    return {
      ok: r.ok && body.ok !== false,
      updating: body.updating === true,
      error: typeof body.error === 'string' ? body.error : undefined,
    };
  } catch {
    return null;
  }
}

async function postSelfUpdate(enabled: boolean): Promise<{ ok: boolean; selfUpdate: boolean; error?: string } | null> {
  try {
    const r = await apiFetch('/api/admin/update/self-update', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ enabled }),
    });
    const body = (await r.json().catch(() => ({}))) as { ok?: unknown; selfUpdate?: unknown; error?: unknown };
    return {
      ok: r.ok && body.ok !== false,
      selfUpdate: body.selfUpdate === true,
      error: typeof body.error === 'string' ? body.error : undefined,
    };
  } catch {
    return null;
  }
}

async function postFleet(path: string, payload: Record<string, unknown>): Promise<{ ok: boolean; error?: string } | null> {
  try {
    const r = await apiFetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify(payload),
    });
    const body = (await r.json().catch(() => ({}))) as { ok?: unknown; error?: unknown };
    return { ok: r.ok && body.ok !== false, error: typeof body.error === 'string' ? body.error : undefined };
  } catch {
    return null;
  }
}

export function AdminUpdateTab() {
  const [info, setInfo] = useState<UpdateInfo | null>(null);
  const [fleet, setFleet] = useState<FleetInfo[]>([]);
  const [loadErr, setLoadErr] = useState('');
  const [nudge, setNudge] = useState(0);
  const [busy, setBusy] = useState(false);
  const [toggleBusy, setToggleBusy] = useState(false);
  const [fleetBusy, setFleetBusy] = useState('');
  const [msg, setMsg] = useState<Msg>(null);

  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setInterval> | null = null;
    const pull = () => {
      void getJSON<UpdateInfo>('/api/admin/update').then((r) => {
        if (!live) return;
        if (r.ok) {
          setInfo(r.data);
          setLoadErr('');
        } else {
          setLoadErr(r.message);
        }
      });
      void getJSON<{ containers: FleetInfo[] }>('/api/admin/update/fleet').then((r) => {
        if (live && r.ok) setFleet(r.data.containers);
      });
    };
    pull();
    // The supervisor polls on its own, so the panel follows it while it is open.
    timer = setInterval(pull, 10_000);
    return () => {
      live = false;
      if (timer) clearInterval(timer);
    };
  }, [nudge]);

  const running = sha(info?.running ?? '');
  const latest = sha(info?.latest ?? '');
  const known = !!running && !!latest;
  const behind = known && !running.startsWith(latest) && !latest.startsWith(running);
  const updating = info?.updating ?? false;
  const selfUpdate = info?.selfUpdate ?? false;

  const toggleSelfUpdate = async () => {
    setToggleBusy(true);
    setMsg(null);
    const r = await postSelfUpdate(!selfUpdate);
    setToggleBusy(false);
    if (!r || !r.ok) {
      setMsg({ tone: 'err', text: 'Could not change self-update. Check that this container runs the supervisor.' });
      return;
    }
    setMsg({
      tone: 'ok',
      text: r.selfUpdate
        ? 'Self-update is on. The supervisor checks for a new build every five minutes.'
        : 'Self-update is off. The supervisor keeps serving this build until you turn it on again.',
    });
    setNudge((n) => n + 1);
  };

  const fleetAction = async (id: string, action: 'toggle' | 'update', current: FleetInfo) => {
    setFleetBusy(`${id}:${action}`);
    setMsg(null);
    const r =
      action === 'toggle'
        ? await postFleet('/api/admin/update/fleet/self-update', { container: id, enabled: !current.selfUpdate })
        : await postFleet('/api/admin/update/fleet/update', { container: id });
    setFleetBusy('');
    if (!r || !r.ok) {
      const why = r?.error === 'self_update_off' ? 'Turn self-update on first.' : 'The container did not take the request.';
      setMsg({ tone: 'err', text: `Could not update ${id}. ${why}` });
      return;
    }
    setMsg({
      tone: 'ok',
      text:
        action === 'toggle'
          ? `Self-update is now ${current.selfUpdate ? 'off' : 'on'} on ${id}.`
          : `Asked ${id} to check for a new build now.`,
    });
    setNudge((n) => n + 1);
  };

  const updateNow = async () => {
    setBusy(true);
    setMsg(null);
    const r = await postUpdate();
    setBusy(false);
    if (!r || !r.ok) {
      setMsg({
        tone: 'err',
        text:
          r?.error === 'self_update_off'
            ? 'Self-update is off. Turn it on first, then try Update now.'
            : 'The supervisor did not take the request. Check that the container runs the supervisor.',
      });
      return;
    }
    setMsg({
      tone: 'ok',
      text: 'Asked the supervisor to check now. The new build warms up next to this one; players in a match stay on the build they started with.',
    });
    setNudge((n) => n + 1);
  };

  return (
    <div className='flex flex-col gap-5'>
      {loadErr && <Banner msg={{ tone: 'err', text: loadErr }} />}
      <Banner msg={msg} onClose={() => setMsg(null)} />

      <Plate
        title='App build'
        sub='The supervisor checks the release feed every five minutes and swaps the app process behind its proxy. Self-update is on by default. You can turn it off or ask for a check now.'
        right={
          <span className='flex items-center gap-2 text-[12px] uppercase tracking-[0.08em]'>
            <span className='adm-pulse' data-off={updating ? undefined : ''} aria-hidden />
            <span style={{ color: updating ? 'var(--adm-warn)' : 'var(--adm-ink-3)' }}>
              {updating ? 'Updating' : 'Serving'}
            </span>
          </span>
        }
      >
        <div className='flex flex-col gap-5'>
          <div className='grid gap-4 sm:grid-cols-3'>
            <div className='flex flex-col gap-1'>
              <span className='adm-section-label'>Running build</span>
              <span className='text-[14px] text-[var(--adm-ink)]' title={info?.running || undefined}>
                {running ? <span className='font-mono tabular-nums'>{running}</span> : '—'}
              </span>
            </div>
            <div className='flex flex-col gap-1'>
              <span className='adm-section-label'>Newest build</span>
              <span className='text-[14px] text-[var(--adm-ink)]' title={info?.latest || undefined}>
                {latest ? <span className='font-mono tabular-nums'>{latest}</span> : '—'}
              </span>
            </div>
            <div className='flex flex-col gap-1'>
              <span className='adm-section-label'>Checked</span>
              <span className='text-[14px] text-[var(--adm-ink)]'>{info ? ago(info.checkedAt) : '—'}</span>
            </div>
          </div>

          <div className='flex flex-wrap items-center gap-3 border-t border-[var(--adm-line)] pt-4'>
            <span
              className='text-[13px]'
              style={{ color: behind ? 'var(--adm-warn)' : 'var(--adm-ink-2)' }}
              data-update-state={behind ? 'behind' : known ? 'current' : 'unknown'}
            >
              {selfUpdate
                ? behind
                  ? 'A newer build is published. Update now, or wait for the next five-minute check.'
                  : known
                    ? 'Up to date.'
                    : 'The running build or the published release could not be read.'
                : 'Self-update is off. The supervisor only serves this build.'}
            </span>
            <span className='ml-auto flex flex-wrap items-center gap-2'>
              <button
                type='button'
                className='adm-btn'
                disabled={toggleBusy || !info?.supervisor}
                onClick={() => void toggleSelfUpdate()}
                data-action='update-self-update'
              >
                {selfUpdate ? 'Turn self-update off' : 'Turn self-update on'}
              </button>
              <button type='button' className='adm-btn' onClick={() => setNudge((n) => n + 1)} data-action='update-check'>
                Check for update
              </button>
              <button
                type='button'
                className='adm-btn primary'
                disabled={busy || updating || !selfUpdate}
                onClick={() => void updateNow()}
                data-action='update-now'
              >
                {updating ? 'Updating…' : busy ? 'Asking…' : 'Update now'}
              </button>
            </span>
          </div>

          <p className='text-[13px] text-[var(--adm-ink-2)]'>
            The supervisor starts the new build on its own port and waits for its health check before it takes traffic. A
            match that is already running finishes on the build it started on; the next match runs the new one.
          </p>
        </div>
      </Plate>

      {fleet.some((c) => c.online) && (
        <Plate
          title='Containers'
          sub='Supervisors on the other app containers. Self-update is on by default. Turn it off or ask one container for a check here.'
        >
          <div className='flex flex-col'>
            {fleet
              .filter((c) => c.online)
              .map((c) => {
                const cr = sha(c.running);
                const cl = sha(c.latest);
                const ck = !!cr && !!cl;
                const cbehind = ck && !cr.startsWith(cl) && !cl.startsWith(cr);
                const state = c.updating
                  ? 'Updating'
                  : cbehind
                    ? 'Update available'
                    : ck
                      ? 'Up to date'
                      : 'Build unknown';
                return (
                  <div
                    key={c.id}
                    className='flex flex-col gap-2 border-t border-[var(--adm-line)] py-3 first:border-t-0 first:pt-0 last:pb-0'
                  >
                    <div className='flex flex-wrap items-center gap-3'>
                      <span className='font-mono text-[13px] text-[var(--adm-ink)]'>{c.id}</span>
                      <span
                        className='text-[13px]'
                        style={{ color: c.updating || cbehind ? 'var(--adm-warn)' : 'var(--adm-ink-2)' }}
                        data-update-state={cbehind ? 'behind' : ck ? 'current' : 'unknown'}
                      >
                        {state}
                        {!c.selfUpdate && ' · Self-update off'}
                      </span>
                      <span className='ml-auto flex flex-wrap items-center gap-2'>
                        <button
                          type='button'
                          className='adm-btn'
                          disabled={fleetBusy !== '' || !c.selfUpdate}
                          onClick={() => void fleetAction(c.id, 'update', c)}
                          data-action='fleet-update-now'
                        >
                          Update now
                        </button>
                        <button
                          type='button'
                          className='adm-btn'
                          disabled={fleetBusy !== ''}
                          onClick={() => void fleetAction(c.id, 'toggle', c)}
                          data-action='fleet-toggle-self-update'
                        >
                          {c.selfUpdate ? 'Turn off' : 'Turn on'}
                        </button>
                      </span>
                    </div>
                    <div className='flex flex-wrap items-center gap-x-5 gap-y-1 text-[12px] text-[var(--adm-ink-2)]'>
                      <span>
                        Running <span className='font-mono tabular-nums' title={c.running || undefined}>{cr || '—'}</span>
                      </span>
                      <span>
                        Newest <span className='font-mono tabular-nums' title={c.latest || undefined}>{cl || '—'}</span>
                      </span>
                    </div>
                  </div>
                );
              })}
          </div>
        </Plate>
      )}
    </div>
  );
}
