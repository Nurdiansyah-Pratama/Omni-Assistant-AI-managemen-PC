import { useState } from "react";
import type { PendingApproval } from "../../types/systemControl";

interface ApprovalBannerProps {
  approvals: PendingApproval[];
  onApprove: (id: string) => Promise<void>;
  onReject: (id: string) => Promise<void>;
}

export function ApprovalBanner({
  approvals,
  onApprove,
  onReject,
}: ApprovalBannerProps) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const pending = approvals.filter((item) => item.status === "pending");

  if (pending.length === 0) return null;

  return (
    <section className="max-h-52 space-y-2 overflow-y-auto border-b border-amber-200 bg-amber-50/95 px-3.5 py-2.5">
      <div className="flex items-center justify-between">
        <p className="text-[11px] font-bold text-amber-900">
          🛡️ Membutuhkan Izin Anda ({pending.length})
        </p>
        <span className="text-[9px] text-amber-700">
          Tidak dieksekusi tanpa persetujuan
        </span>
      </div>

      {pending.map((item) => {
        const isBusy = busyId === item.id;
        const riskStyle =
          item.risk === "high"
            ? "bg-red-100 text-red-700"
            : item.risk === "medium"
              ? "bg-amber-200/80 text-amber-900"
              : "bg-sky-100 text-sky-800";
        const riskLabel =
          item.risk === "high"
            ? "Risiko Tinggi"
            : item.risk === "medium"
              ? "Perlu Izin"
              : "Ringan";

        return (
          <div
            key={item.id}
            className="rounded-xl border border-amber-300/80 bg-white p-2.5 shadow-sm"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="text-xs font-semibold text-slate-900">
                  {item.title}
                </p>
                <p className="truncate text-[11px] font-medium text-indigo-700">
                  Target: {item.target}
                </p>
              </div>
              <span
                className={`shrink-0 rounded-full px-2 py-0.5 text-[9px] font-semibold ${riskStyle}`}
              >
                {riskLabel}
              </span>
            </div>

            <p className="mt-1 text-[10px] leading-snug text-slate-600">
              {item.reason}
            </p>

            <div className="mt-2 flex gap-1.5">
              <button
                type="button"
                disabled={isBusy}
                onClick={async () => {
                  setBusyId(item.id);
                  try {
                    await onApprove(item.id);
                  } finally {
                    setBusyId(null);
                  }
                }}
                className="flex-1 rounded-lg bg-emerald-600 px-2.5 py-1.5 text-[10px] font-semibold text-white transition hover:bg-emerald-700 disabled:opacity-50"
              >
                {isBusy ? "Menjalankan..." : "✓ Izinkan & Jalankan"}
              </button>
              <button
                type="button"
                disabled={isBusy}
                onClick={async () => {
                  setBusyId(item.id);
                  try {
                    await onReject(item.id);
                  } finally {
                    setBusyId(null);
                  }
                }}
                className="rounded-lg border border-slate-200 bg-slate-100 px-3 py-1.5 text-[10px] font-semibold text-slate-700 transition hover:bg-red-50 hover:text-red-700 disabled:opacity-50"
              >
                ✕ Tolak
              </button>
            </div>
          </div>
        );
      })}
    </section>
  );
}
