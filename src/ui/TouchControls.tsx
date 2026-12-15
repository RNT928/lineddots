import { useEffect, useRef } from 'react';
import type { TouchButtonAction } from '../game/touch-input';
import './touch.css';

// On-screen controls for touch devices. Every handler writes straight into the
// input manager through the callbacks — no React state on the hot path, so a
// dragged stick or a held trigger never re-renders the HUD.
//
// There is no aim assist or snap: the stick is quantized to the keyboard's four
// movement booleans (see stickAxes) and look is a plain drag, so touch plays the
// same game as mouse + keyboard.

type Props = {
  abilityLabel: string;
  useAction: 'plant' | 'defuse' | null;
  onMove: (x: number, y: number) => void;
  onLook: (dxPx: number, dyPx: number) => void;
  onButton: (action: TouchButtonAction, down: boolean) => void;
  onPause: () => void;
};

const BUTTONS: ReadonlyArray<{ action: TouchButtonAction; label: string; className: string }> = [
  { action: 'fire', label: 'Fire', className: 'touch-btn-fire' },
  { action: 'jump', label: 'Jump', className: 'touch-btn-jump' },
  { action: 'dash', label: 'Dash', className: 'touch-btn-dash' },
];

export function TouchControls({ abilityLabel, useAction, onMove, onLook, onButton, onPause }: Props) {
  const stickRef = useRef<HTMLDivElement>(null);
  const knobRef = useRef<HTMLDivElement>(null);
  const stickId = useRef<number | null>(null);
  const lookId = useRef<number | null>(null);
  const lookLast = useRef({ x: 0, y: 0 });
  // The parent re-renders at the HUD's ~20 Hz cadence, so keep the latest
  // callbacks in a ref instead of re-binding every pointer handler.
  const cb = useRef({ onMove, onLook, onButton });
  useEffect(() => {
    cb.current = { onMove, onLook, onButton };
  }, [onMove, onLook, onButton]);
  // Anything still held when the pad disappears (pause, match over, results)
  // must be released, or the trigger stays down into the next screen.
  const held = useRef<Set<TouchButtonAction>>(new Set());
  useEffect(
    () => () => {
      for (const action of held.current) cb.current.onButton(action, false);
      held.current.clear();
    },
    [],
  );

  // The plant/defuse button disappears when the action is no longer allowed
  // (bomb planted, walked off site). Release it so the held input cannot stick.
  useEffect(() => {
    if (useAction !== null || !held.current.has('use')) return;
    held.current.delete('use');
    cb.current.onButton('use', false);
  }, [useAction]);

  const press = (action: TouchButtonAction, down: boolean) => {
    if (down) held.current.add(action);
    else held.current.delete(action);
    cb.current.onButton(action, down);
  };

  const moveStick = (clientX: number, clientY: number) => {
    const base = stickRef.current;
    const knob = knobRef.current;
    if (!base || !knob) return;
    const rect = base.getBoundingClientRect();
    const radius = rect.width / 2;
    // The knob travels inside 62% of the ring, so the thumb never loses contact
    // and a drag past the edge simply pins to full tilt.
    const travel = radius * 0.62;
    let dx = clientX - (rect.left + radius);
    let dy = clientY - (rect.top + radius);
    const len = Math.hypot(dx, dy);
    if (len > travel) {
      dx = (dx / len) * travel;
      dy = (dy / len) * travel;
    }
    knob.style.transform = `translate(${dx}px, ${dy}px)`;
    cb.current.onMove(dx / travel, -dy / travel); // screen-down is backwards
  };

  const releaseStick = () => {
    stickId.current = null;
    if (knobRef.current) knobRef.current.style.transform = '';
    cb.current.onMove(0, 0);
  };

  return (
    <div className='touch-root'>
      {/* Look pad: the whole screen behind the stick and buttons. */}
      <div
        className='touch-look'
        onPointerDown={(e) => {
          if (lookId.current !== null) return;
          lookId.current = e.pointerId;
          lookLast.current = { x: e.clientX, y: e.clientY };
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          if (lookId.current !== e.pointerId) return;
          const dx = e.clientX - lookLast.current.x;
          const dy = e.clientY - lookLast.current.y;
          lookLast.current = { x: e.clientX, y: e.clientY };
          if (dx !== 0 || dy !== 0) cb.current.onLook(dx, dy);
        }}
        onPointerUp={(e) => {
          if (lookId.current === e.pointerId) lookId.current = null;
        }}
        onPointerCancel={(e) => {
          if (lookId.current === e.pointerId) lookId.current = null;
        }}
      />

      <div
        ref={stickRef}
        className='touch-stick'
        aria-hidden='true'
        onPointerDown={(e) => {
          e.preventDefault();
          if (stickId.current !== null) return;
          stickId.current = e.pointerId;
          e.currentTarget.setPointerCapture(e.pointerId);
          moveStick(e.clientX, e.clientY);
        }}
        onPointerMove={(e) => {
          if (stickId.current === e.pointerId) moveStick(e.clientX, e.clientY);
        }}
        onPointerUp={(e) => {
          if (stickId.current === e.pointerId) releaseStick();
        }}
        onPointerCancel={(e) => {
          if (stickId.current === e.pointerId) releaseStick();
        }}
        onLostPointerCapture={(e) => {
          if (stickId.current === e.pointerId) releaseStick();
        }}
      >
        <div ref={knobRef} className='touch-knob' />
      </div>

      <div className='touch-cluster'>
        {BUTTONS.map((b) => (
          <TouchButton key={b.action} action={b.action} label={b.label} className={b.className} onPress={press} />
        ))}
        <TouchButton action='ability' label={abilityLabel} className='touch-btn-ability' onPress={press} />
        {useAction && (
          <TouchButton
            key='use'
            action='use'
            label={useAction === 'defuse' ? 'Defuse' : 'Plant'}
            className='touch-btn-use'
            onPress={press}
          />
        )}
      </div>

      <button
        type='button'
        className='touch-pause font-mono text-[12px] font-bold tracking-[0.08em]'
        aria-label='Pause'
        onPointerDown={(e) => {
          e.preventDefault();
          e.stopPropagation();
          onPause();
        }}
      >
        II
      </button>
    </div>
  );
}

function TouchButton({
  action,
  label,
  className,
  onPress,
}: {
  action: TouchButtonAction;
  label: string;
  className: string;
  onPress: (action: TouchButtonAction, down: boolean) => void;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  const release = () => {
    ref.current?.classList.remove('is-down');
    onPress(action, false);
  };
  return (
    <button
      ref={ref}
      type='button'
      aria-label={label}
      className={`touch-btn ${className} font-mono text-[10px] font-semibold uppercase tracking-[0.12em] sm:text-[11px]`}
      onPointerDown={(e) => {
        e.preventDefault();
        e.stopPropagation();
        e.currentTarget.setPointerCapture(e.pointerId);
        ref.current?.classList.add('is-down');
        onPress(action, true);
      }}
      onPointerUp={release}
      onPointerCancel={release}
      onLostPointerCapture={release}
      onContextMenu={(e) => e.preventDefault()}
    >
      {label}
    </button>
  );
}
