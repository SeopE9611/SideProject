"use client";

import { useEffect, useState } from "react";
import { Clock3 } from "lucide-react";

export function PaymentDeadline({ expiresAt, serverTime, openedAt }: { expiresAt: string; serverTime: string; openedAt?: string }) {
  const duration = Date.parse(expiresAt) - Date.parse(serverTime);
  const [remaining, setRemaining] = useState(duration);

  useEffect(() => {
    const startedAt = performance.now();
    const tick = () => setRemaining(Math.max(0, duration - (performance.now() - startedAt)));
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [duration, expiresAt, serverTime]);

  if (!Number.isFinite(duration) || duration <= 0 || remaining <= 0) return null;
  const windowLength = openedAt ? Date.parse(expiresAt) - Date.parse(openedAt) : 0;
  const seconds = Math.ceil(remaining / 1000);
  return (
    <div className="space-y-2 rounded-xl bg-muted p-3 text-sm">
      <div className="flex items-center justify-between gap-3">
        <span className="flex items-center gap-2"><Clock3 className="size-4" aria-hidden="true" /> 남은 결제 시간</span>
        <strong className="tabular-nums">{Math.floor(seconds / 60)}분 {seconds % 60}초</strong>
      </div>
      {windowLength > 0 ? <progress aria-label="남은 결제 시간" className="h-1.5 w-full accent-primary" max={windowLength} value={Math.min(remaining, windowLength)} /> : null}
    </div>
  );
}
