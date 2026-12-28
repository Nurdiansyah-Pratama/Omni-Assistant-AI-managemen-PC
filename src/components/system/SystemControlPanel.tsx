import { useCallback, useEffect, useState } from "react";
import type {
  AutomationSettings,
  BatteryMode,
  FanMode,
  InstalledAppEntry,
  LaptopHealthReport,
  MaintenanceItemId,
  MyAsusPatch,
  SamsungMode,
  ScheduledTask,
  StartupAppStatus,
  SystemStatus,
  TaskManagerSnapshot,
} from "../../types/systemControl";

interface SystemControlPanelProps {
  status: SystemStatus | null;
  settings: AutomationSettings;
  isBusy: boolean;
  error: string;
  onSaveSettings: (settings: AutomationSettings) => void;
  onSetFanMode: (mode: FanMode) => void;
  onSetBatteryMode: (mode: BatteryMode) => void;
  onFreeUpMemory: () => void;
  onOpenMyAsus: () => void;
  onSetSamsungMode: (mode: SamsungMode) => void;
  onOpenSamsungMagician: () => void;
  onSystemChanged?: () => void;
  onClose: () => void;
}

export function SystemControlPanel({
  status,
  settings,
  isBusy,
  error,
  onSaveSettings,
  onSetFanMode,
  onSetBatteryMode,
  onFreeUpMemory,
  onOpenMyAsus,
  onSetSamsungMode,
  onOpenSamsungMagician,
  onSystemChanged,
  onClose,
}: SystemControlPanelProps) {
  const [draft, setDraft] = useState(settings);
  const [tasks, setTasks] = useState<ScheduledTask[]>([]);
  const [taskBusy, setTaskBusy] = useState(false);
  const [tmSnapshot, setTmSnapshot] = useState<TaskManagerSnapshot | null>(null);
  const [tmLoading, setTmLoading] = useState(false);
  const [tmTab, setTmTab] = useState<"processes" | "startup" | "apps">("processes");
  const [appQuery, setAppQuery] = useState("");
  const [installedApps, setInstalledApps] = useState<InstalledAppEntry[]>([]);
  const [pcmFeedback, setPcmFeedback] = useState("");
  const [careReport, setCareReport] = useState<LaptopHealthReport | null>(null);
  const [careLoading, setCareLoading] = useState(false);
  const [careTab, setCareTab] = useState<"tips" | "schedule" | "guides">("tips");
  const [startupStatus, setStartupStatus] = useState<StartupAppStatus | null>(null);
  const [startupBusy, setStartupBusy] = useState(false);
  const [bridgeBusy, setBridgeBusy] = useState(false);
  const [bridgeFeedback, setBridgeFeedback] = useState("");
  const [boostBusy, setBoostBusy] = useState(false);
  const [batterySlider, setBatterySlider] = useState<number>(80);
  const [dimmingSlider, setDimmingSlider] = useState<number>(100);

  useEffect(() => {
    if (status?.batteryLimit) {
      setBatterySlider(status.batteryLimit);
    } else if (status?.batteryMode) {
      setBatterySlider(
        status.batteryMode === "lifespan"
          ? 60
          : status.batteryMode === "full"
            ? 100
            : 80,
      );
    }
  }, [status?.batteryLimit, status?.batteryMode]);

  useEffect(() => {
    if (status?.myasus?.oledFlickerFreeDimming !== undefined) {
      setDimmingSlider(status.myasus.oledFlickerFreeDimming);
    }
  }, [status?.myasus?.oledFlickerFreeDimming]);

  const handleRunPcBoost = async () => {
    if (!window.assistant?.runPcBoost) return;
    setBoostBusy(true);
    setPcmFeedback("");
    try {
      const msg = await window.assistant.runPcBoost(false);
      setPcmFeedback(msg);
      setBridgeFeedback(msg);
      onSystemChanged?.();
      void loadTaskManager(true);
    } catch (err) {
      const em = err instanceof Error ? err.message : "Gagal menjalankan PC Boost.";
      setPcmFeedback(em);
      setBridgeFeedback(em);
    } finally {
      setBoostBusy(false);
    }
  };

  const handleOpenPcManager = async () => {
    if (!window.assistant?.openPcManager) return;
    setBridgeBusy(true);
    try {
      const msg = await window.assistant.openPcManager();
      setPcmFeedback(msg);
      setBridgeFeedback(msg);
    } catch (err) {
      const em = err instanceof Error ? err.message : "Gagal membuka PC Manager.";
      setPcmFeedback(em);
      setBridgeFeedback(em);
    } finally {
      setBridgeBusy(false);
    }
  };

  const applyMyAsus = async (patch: MyAsusPatch) => {
    if (!window.assistant?.updateMyAsusControls) return;
    setBridgeBusy(true);
    setBridgeFeedback("");
    try {
      const msg = await window.assistant.updateMyAsusControls(patch);
      setBridgeFeedback(msg);
      onSystemChanged?.();
    } catch (err) {
      setBridgeFeedback(
        err instanceof Error ? err.message : "Gagal mengubah pengaturan ASUS.",
      );
    } finally {
      setBridgeBusy(false);
    }
  };

  const handleSetControlMode = async (
    mode: "auto" | "manual",
    target: "all" | "fan" | "battery" = "all",
  ) => {
    if (!window.assistant?.setControlMode) return;
    setBridgeBusy(true);
    setBridgeFeedback("");
    try {
      const msg = await window.assistant.setControlMode(mode, target);
      setBridgeFeedback(msg);
      onSystemChanged?.();
    } catch (err) {
      setBridgeFeedback(
        err instanceof Error ? err.message : "Gagal mengubah mode kontrol.",
      );
    } finally {
      setBridgeBusy(false);
    }
  };

  useEffect(() => setDraft(settings), [settings]);

  const loadStartupStatus = useCallback(async () => {
    if (!window.assistant?.getStartupStatus) return;
    try {
      setStartupStatus(await window.assistant.getStartupStatus());
    } catch {}
  }, []);

  useEffect(() => {
    void loadStartupStatus();
  }, [loadStartupStatus]);

  const handleToggleStartup = async (enabled: boolean) => {
    if (!window.assistant?.setStartupEnabled) return;
    setStartupBusy(true);
    try {
      setStartupStatus(await window.assistant.setStartupEnabled(enabled));
    } catch {
      await loadStartupStatus();
    } finally {
      setStartupBusy(false);
    }
  };

  const loadCareReport = useCallback(async (force = false) => {
    if (!window.assistant?.getLaptopHealthReport) return;
    setCareLoading(true);
    try {
      setCareReport(await window.assistant.getLaptopHealthReport(force));
    } finally {
      setCareLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadCareReport(false);
  }, [loadCareReport]);

  const handleMarkCareDone = async (itemId: MaintenanceItemId) => {
    if (!window.assistant?.markMaintenanceDone) return;
    setCareLoading(true);
    try {
      setCareReport(await window.assistant.markMaintenanceDone({ itemId }));
    } finally {
      setCareLoading(false);
    }
  };

  const loadTaskManager = useCallback(async (force = false) => {
    if (!window.assistant?.getTaskManagerSnapshot) return;
    setTmLoading(true);
    try {
      setTmSnapshot(await window.assistant.getTaskManagerSnapshot(force));
    } finally {
      setTmLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadTaskManager(false);
  }, [loadTaskManager]);

  const handleSearchApps = async () => {
    if (!window.assistant?.listInstalledApps) return;
    setTmLoading(true);
    try {
      setInstalledApps(await window.assistant.listInstalledApps(appQuery));
    } finally {
      setTmLoading(false);
    }
  };

  const loadTasks = useCallback(async () => {
    if (!window.assistant?.listScheduledTasks) return;
    try {
      setTasks(await window.assistant.listScheduledTasks());
    } catch {}
  }, []);

  useEffect(() => {
    void loadTasks();
    const timer = window.setInterval(() => void loadTasks(), 10_000);
    return () => window.clearInterval(timer);
  }, [loadTasks]);

  const handleRestoreAuto = async (target: "all" | "fan" | "battery" = "all") => {
    if (!window.assistant?.restoreAutoControl) return;
    setTaskBusy(true);
    try {
      await window.assistant.restoreAutoControl(target);
      await loadTasks();
      onSystemChanged?.();
    } finally {
      setTaskBusy(false);
    }
  };

  const handleToggleTask = async (task: ScheduledTask) => {
    if (!window.assistant?.toggleScheduledTask) return;
    setTaskBusy(true);
    try {
      await window.assistant.toggleScheduledTask({
        id: task.id,
        enabled: !task.enabled,
      });
      await loadTasks();
    } finally {
      setTaskBusy(false);
    }
  };

  const handleDeleteTask = async (id: string) => {
    if (!window.assistant?.deleteScheduledTask) return;
    setTaskBusy(true);
    try {
      const res = await window.assistant.deleteScheduledTask(id);
      setTasks(res.remaining);
    } finally {
      setTaskBusy(false);
    }
  };

  const updateNumber = (
    key: keyof AutomationSettings,
    value: string,
  ) => {
    setDraft((current) => ({
      ...current,
      [key]: Number(value),
    }));
  };

  return (
    <section className="max-h-[420px] overflow-y-auto border-b border-slate-200 bg-slate-50 px-4 py-3">
      <div className="mb-3 flex items-start justify-between">
        <div>
          <h2 className="text-sm font-semibold text-slate-900">
            Kontrol Sistem
          </h2>
          <p className="text-[11px] text-slate-500">
            ASUS VivoBook dan Samsung SSD
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="rounded-lg px-2 py-1 text-xs text-slate-500 hover:bg-slate-200"
        >
          Tutup
        </button>
      </div>

      <div className="grid grid-cols-2 gap-2">
        <StatusCard
          label="Suhu CPU/ACPI"
          value={
            status?.temperatureCelsius === null ||
            status?.temperatureCelsius === undefined
              ? "Tidak tersedia"
              : `${status.temperatureCelsius.toFixed(1)} C`
          }
          warning={
            (status?.temperatureCelsius ?? 0) >= draft.hotTemperature
          }
          detail={status?.temperatureSource}
        />
        <StatusCard
          label="RAM"
          value={
            status
              ? `${status.memoryUsedPercent}% · ${status.memoryAvailableMb} MB bebas`
              : "Membaca..."
          }
          warning={
            (status?.memoryUsedPercent ?? 0) >=
            draft.memoryWarningPercent
          }
          detail="Memori fisik Windows"
        />
      </div>

      <div className="mt-2 grid grid-cols-2 gap-2">
        <StatusCard
          label="CPU Load"
          value={formatPercent(status?.cpuLoadPercent)}
          warning={(status?.cpuLoadPercent ?? 0) >= 90}
          detail={
            status?.hardwareMonitorConnected
              ? "LibreHardwareMonitor"
              : "Aktifkan WMI atau Remote Web Server"
          }
        />
        <StatusCard
          label="GPU"
          value={status?.gpuName ?? "Membaca..."}
          warning={(status?.gpuTemperatureCelsius ?? 0) >= 85}
          detail={formatGpuDetail(status)}
        />
        <StatusCard
          label="Fan"
          value={
            status?.fanRpm === null || status?.fanRpm === undefined
              ? "Tidak tersedia"
              : `${status.fanRpm.toFixed(0)} RPM`
          }
          warning={false}
          detail={status?.fanSource}
        />
        <StatusCard
          label="LHM"
          value={status?.hardwareMonitorConnected ? "Terhubung" : "Fallback"}
          warning={false}
          detail={status?.temperatureSource}
        />
        <StatusCard
          label="Baterai"
          value={
            status?.batteryPercent === null ||
            status?.batteryPercent === undefined
              ? status
                ? status.onBattery
                  ? "Pakai Baterai"
                  : "Adaptor AC"
                : "Membaca..."
              : `${status.batteryPercent}% · ${status.onBattery ? "Baterai" : "Adaptor AC"}`
          }
          warning={
            status?.batteryPercent !== null &&
            status?.batteryPercent !== undefined &&
            status.batteryPercent <= 20 &&
            status.onBattery
          }
          detail={
            status?.batteryFullCountdownMinutes !== null &&
            status?.batteryFullCountdownMinutes !== undefined
              ? `100% → Balanced dalam ${status.batteryFullCountdownMinutes} mnt`
              : `Mode cas: ${formatBatteryModeLabel(status?.batteryMode)}`
          }
        />
        <StatusCard
          label="Beban Kerja"
          value={formatWorkloadState(status?.workloadState)}
          warning={
            status?.workloadState === "gaming" ||
            status?.workloadState === "heavy"
          }
          detail={status?.workloadSummary ?? "Mendeteksi otomatis..."}
        />
      </div>

      {/* Autonomous Laptop Health & Hardware Care Advisor */}
      <div className="mt-3 rounded-xl border border-emerald-200 bg-emerald-50/60 p-3">
        <div className="flex items-start justify-between gap-2">
          <div>
            <p className="text-xs font-semibold text-slate-800">
              Perawatan Mesin &amp; Kesehatan Laptop
            </p>
            <p className="text-[10px] text-slate-500">
              {careReport
                ? `Skor ${careReport.overallScore}/100 (${careReport.grade}) · Baterai ${careReport.batteryHealth.healthPercent ?? "?"}% · ${careReport.drives[0]?.name ?? "Disk OK"}`
                : "Membaca kesehatan baterai, SSD & tren suhu..."}
            </p>
          </div>
          <div className="flex items-center gap-1">
            {careReport && (
              <span
                className={`rounded-full px-2 py-0.5 text-[9px] font-bold ${
                  careReport.overallScore >= 85
                    ? "bg-emerald-100 text-emerald-700"
                    : careReport.overallScore >= 70
                      ? "bg-amber-100 text-amber-800"
                      : "bg-red-100 text-red-700"
                }`}
              >
                {careReport.overallScore}/100
              </span>
            )}
            <button
              type="button"
              disabled={careLoading}
              onClick={() => void loadCareReport(true)}
              className="rounded-lg border border-emerald-200 bg-white px-2 py-0.5 text-[9px] font-semibold text-emerald-700 hover:bg-emerald-50 disabled:opacity-50"
            >
              {careLoading ? "..." : "Cek"}
            </button>
          </div>
        </div>

        {careReport && (
          <>
            <div className="mt-2 grid grid-cols-2 gap-1.5">
              <div className="rounded-lg bg-white p-2 text-[10px]">
                <span className="block text-[9px] text-slate-400">
                  Kesehatan Baterai
                </span>
                <strong className="text-slate-800">
                  {careReport.batteryHealth.healthPercent !== null
                    ? `${careReport.batteryHealth.healthPercent}%`
                    : "Tidak terbaca"}
                </strong>
                {careReport.batteryHealth.fullChargeCapacityMwh &&
                  careReport.batteryHealth.designCapacityMwh && (
                    <span className="block text-[9px] text-slate-500">
                      {(careReport.batteryHealth.fullChargeCapacityMwh / 1000).toFixed(1)} /{" "}
                      {(careReport.batteryHealth.designCapacityMwh / 1000).toFixed(1)} Wh
                    </span>
                  )}
              </div>
              <div className="rounded-lg bg-white p-2 text-[10px]">
                <span className="block text-[9px] text-slate-400">
                  Kesehatan SSD &amp; C:
                </span>
                <strong className="text-slate-800">
                  {careReport.drives[0]?.healthStatus ?? "Healthy"}
                </strong>
                {careReport.volumes[0] && (
                  <span className="block text-[9px] text-slate-500">
                    {careReport.volumes[0].drive} bebas {careReport.volumes[0].freeGb} GB (
                    {careReport.volumes[0].freePercent}%)
                  </span>
                )}
              </div>
            </div>

            <div className="mt-2 grid grid-cols-3 gap-1">
              {[
                { id: "tips" as const, label: "Tips Aktif" },
                { id: "schedule" as const, label: "Jadwal Rawat" },
                { id: "guides" as const, label: "Paste & Kipas" },
              ].map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setCareTab(tab.id)}
                  className={`rounded-lg px-2 py-1 text-[10px] font-semibold transition ${
                    careTab === tab.id
                      ? "bg-emerald-700 text-white"
                      : "bg-white text-slate-600 hover:bg-emerald-100/60"
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            {careTab === "tips" && (
              <div className="mt-2 space-y-1.5">
                <p className="rounded-lg bg-white px-2 py-1.5 text-[10px] text-slate-600">
                  <strong className="text-slate-800">Thermal:</strong>{" "}
                  {careReport.thermal.thermalDiagnosis}
                </p>
                {careReport.activeTips.map((tip) => (
                  <div
                    key={tip.id}
                    className={`rounded-lg border p-2 text-[10px] ${
                      tip.severity === "action"
                        ? "border-red-200 bg-red-50/70"
                        : tip.severity === "warn"
                          ? "border-amber-200 bg-amber-50/70"
                          : "border-emerald-100 bg-white"
                    }`}
                  >
                    <p className="font-semibold text-slate-800">{tip.title}</p>
                    <p className="mt-0.5 text-[9px] text-slate-600">
                      {tip.summary}
                    </p>
                    <p className="mt-0.5 text-[9px] text-slate-500">
                      {tip.details}
                    </p>
                  </div>
                ))}
              </div>
            )}

            {careTab === "schedule" && (
              <div className="mt-2 space-y-1.5">
                {careReport.maintenance.map((item) => (
                  <div
                    key={item.id}
                    className="flex items-start justify-between gap-2 rounded-lg bg-white p-2 text-[10px]"
                  >
                    <div className="min-w-0">
                      <p className="font-semibold text-slate-800">
                        {item.status === "urgent"
                          ? "🔴 "
                          : item.status === "due"
                            ? "🟠 "
                            : item.status === "due_soon"
                              ? "🟡 "
                              : "🟢 "}
                        {item.title}
                      </p>
                      <p className="text-[9px] text-slate-500">{item.reason}</p>
                    </div>
                    <button
                      type="button"
                      disabled={careLoading}
                      onClick={() => void handleMarkCareDone(item.id)}
                      className="shrink-0 rounded border border-emerald-200 bg-emerald-50 px-1.5 py-0.5 text-[9px] font-semibold text-emerald-700 hover:bg-emerald-100 disabled:opacity-50"
                    >
                      Sudah
                    </button>
                  </div>
                ))}
              </div>
            )}

            {careTab === "guides" && (
              <div className="mt-2 max-h-48 space-y-1.5 overflow-y-auto pr-0.5">
                {careReport.guides.map((guide) => (
                  <div
                    key={guide.id}
                    className="rounded-lg bg-white p-2 text-[10px]"
                  >
                    <p className="font-semibold text-slate-800">{guide.title}</p>
                    <p className="text-[9px] text-slate-500">{guide.subtitle}</p>
                    <ul className="mt-1 list-disc space-y-0.5 pl-3.5 text-[9px] text-slate-600">
                      {guide.bullets.map((bullet, idx) => (
                        <li key={idx}>{bullet}</li>
                      ))}
                    </ul>
                  </div>
                ))}
              </div>
            )}
          </>
        )}
      </div>

      {/* Windows Startup Apps & Auto-Admin Boot Registration */}
      <div className="mt-3 rounded-xl border border-slate-200 bg-white p-3">
        <div className="flex items-start justify-between gap-2">
          <div>
            <p className="text-xs font-semibold text-slate-800">
              Auto-Start Windows &amp; Hak Akses Admin
            </p>
            <p className="text-[10px] text-slate-500">
              {startupStatus?.message ?? "Memeriksa status Startup Windows..."}
            </p>
          </div>
          <div className="flex shrink-0 flex-col items-end gap-1">
            <span
              className={`rounded-full px-2 py-0.5 text-[9px] font-semibold ${
                startupStatus?.mode === "elevated_task"
                  ? "bg-emerald-100 text-emerald-700"
                  : startupStatus?.enabled
                    ? "bg-sky-100 text-sky-700"
                    : "bg-slate-100 text-slate-500"
              }`}
            >
              {startupStatus?.mode === "elevated_task"
                ? "Auto-Admin Boot"
                : startupStatus?.enabled
                  ? "Startup Standar"
                  : "Nonaktif"}
            </span>
            {startupStatus && (
              <span
                className={`rounded-full px-2 py-0.5 text-[8px] font-semibold ${
                  startupStatus.isAdmin
                    ? "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200"
                    : "bg-amber-50 text-amber-800 ring-1 ring-amber-200"
                }`}
              >
                {startupStatus.isAdmin ? "Sesi: Admin Aktif" : "Sesi: Mode Standar"}
              </span>
            )}
          </div>
        </div>

        {startupStatus && !startupStatus.isAdmin && (
          <div className="mt-2 rounded-lg border border-amber-200 bg-amber-50 p-2 text-[9px] text-amber-900">
            {startupStatus.elevatedTaskRegistered ? (
              <p>
                <strong>Auto-Admin saat Boot sudah aktif!</strong> Saat laptop dinyalakan ulang, Omni otomatis berjalan sebagai Administrator. Untuk sesi ini saja, buka ulang dengan <strong>Run as administrator</strong> bila ingin langsung mengatur kipas/baterai ASUS.
              </p>
            ) : (
              <p>
                <strong>Cukup sekali saja:</strong> Tutup Omni, lalu klik kanan shortcut <strong>Omni Assistant → Run as administrator</strong> sekali. Setelah itu Omni otomatis menyimpan jadwal Auto-Admin Windows — tidak perlu Run as Admin lagi setiap laptop dinyalakan.
              </p>
            )}
          </div>
        )}

        <label className="mt-2 flex cursor-pointer items-center justify-between rounded-lg bg-slate-50 p-2">
          <span>
            <span className="block text-[10px] font-semibold text-slate-700">
              Jalankan Omni otomatis saat Windows menyala
            </span>
            <span className="block text-[9px] text-slate-400">
              {startupStatus?.mode === "elevated_task"
                ? "Terdaftar di Windows Task Scheduler (RunLevel: Highest) tanpa pop-up UAC."
                : "Saat dibuka sebagai Admin sekali, otomatis upgrade ke Auto-Admin Boot."}
            </span>
          </span>
          <input
            type="checkbox"
            disabled={startupBusy || !startupStatus?.supported}
            checked={Boolean(startupStatus?.enabled)}
            onChange={(e) => void handleToggleStartup(e.target.checked)}
            className="h-4 w-4 accent-emerald-600 disabled:opacity-50"
          />
        </label>

        {startupStatus?.executablePath && (
          <p className="mt-1.5 truncate text-[9px] text-slate-400" title={startupStatus.executablePath}>
            Target: {startupStatus.executablePath}
          </p>
        )}

        <button
          type="button"
          onClick={() => void window.assistant?.openStartupSettings()}
          className="mt-2 w-full rounded-lg border border-slate-200 bg-slate-50 py-1.5 text-[10px] font-semibold text-slate-700 hover:bg-slate-100"
        >
          Buka Windows Startup Apps Settings
        </button>
      </div>

      {/* Chat-First Flexible Control & Auto-Return Status */}
      <div className="mt-3 rounded-xl border border-indigo-200 bg-indigo-50/60 p-3">
        <div className="flex items-start justify-between gap-2">
          <div>
            <p className="text-xs font-semibold text-slate-800">
              Kontrol Cerdas via Chat &amp; Jadwal
            </p>
            <p className="text-[10px] text-slate-500">
              Cukup suruh langsung di chat (ganti kipas, baterai, durasi, atau syarat bebas) — bila tidak diminta, Omni otomatis mengatur sendiri.
            </p>
          </div>
          <span
            className={`shrink-0 rounded-full px-2 py-0.5 text-[9px] font-semibold ${
              status?.activeOverrides?.fan ||
              status?.activeOverrides?.battery ||
              status?.pendingBatteryRule
                ? "bg-amber-100 text-amber-800"
                : "bg-emerald-100 text-emerald-700"
            }`}
          >
            {status?.activeOverrides?.fan ||
            status?.activeOverrides?.battery ||
            status?.pendingBatteryRule
              ? "Mode Permintaan"
              : "Otomatis Penuh"}
          </span>
        </div>

        {status?.pendingBatteryRule && (
          <div className="mt-2 rounded-lg border border-sky-200 bg-sky-50 p-2 text-[9px] text-sky-900">
            ⏳ <strong>Menahan pengisian sampai {status.pendingBatteryRule.threshold}%</strong> ({status.pendingBatteryRule.title}) — pemotongan otomatis ke Balanced 80% ditahan sampai target tercapai.
          </div>
        )}

        {(status?.activeOverrides?.fan || status?.activeOverrides?.battery) && (
          <div className="mt-2 rounded-lg border border-amber-200 bg-amber-50 p-2 text-[10px]">
            <p className="font-semibold text-amber-900">
              Sedang mengikuti permintaan Anda (akan otomatis kembali ke Auto):
            </p>
            <div className="mt-1 space-y-0.5 text-[9px] text-amber-800">
              {status.activeOverrides.fan && (
                <p>
                  • Kipas:{" "}
                  <strong>
                    {status.activeOverrides.fan.mode === "performance"
                      ? "Performance"
                      : status.activeOverrides.fan.mode === "whisper"
                        ? "Whisper"
                        : "Standard"}
                  </strong>{" "}
                  {status.activeOverrides.fan.source === "ghelper"
                    ? "(sinkron G-Helper · "
                    : "("}
                  kembali otomatis dalam ~{status.activeOverrides.fan.remainingMinutes} mnt)
                </p>
              )}
              {status.activeOverrides.battery && (
                <p>
                  • Baterai:{" "}
                  <strong>
                    {formatBatteryModeLabel(status.activeOverrides.battery.mode)}
                  </strong>{" "}
                  {status.activeOverrides.battery.source === "ghelper"
                    ? "(sinkron G-Helper · "
                    : "("}
                  kembali otomatis dalam ~{status.activeOverrides.battery.remainingMinutes} mnt)
                </p>
              )}
            </div>
            <button
              type="button"
              disabled={taskBusy}
              onClick={() => void handleRestoreAuto("all")}
              className="mt-2 w-full rounded-lg bg-slate-900 px-2 py-1 text-[10px] font-semibold text-white hover:bg-slate-700 disabled:opacity-50"
            >
              Kembalikan ke Otomatis Sekarang
            </button>
          </div>
        )}

        {tasks.length > 0 ? (
          <div className="mt-2 space-y-1.5">
            {tasks.slice(0, 6).map((task) => (
              <div
                key={task.id}
                className="rounded-lg border border-indigo-100 bg-white p-2"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-[11px] font-semibold text-slate-800">
                      {task.title}
                    </p>
                    <p className="text-[9px] text-slate-500">
                      {formatTaskStatus(task)}
                      {task.repeat ? " · Berulang" : " · Sekali"}
                    </p>
                    {task.lastResult && (
                      <p className="mt-0.5 text-[9px] text-slate-400">
                        {task.lastResult}
                      </p>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      disabled={taskBusy}
                      onClick={() => void handleToggleTask(task)}
                      className="rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-[9px] font-semibold text-slate-600 hover:bg-slate-100"
                    >
                      {task.enabled ? "Pause" : "Aktifkan"}
                    </button>
                    <button
                      type="button"
                      disabled={taskBusy}
                      onClick={() => void handleDeleteTask(task.id)}
                      className="rounded border border-red-200 bg-red-50 px-1.5 py-0.5 text-[9px] font-semibold text-red-600 hover:bg-red-100"
                    >
                      Hapus
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <p className="mt-2 rounded-lg bg-white/80 p-2 text-[10px] leading-relaxed text-slate-600">
            Contoh langsung di chat: <em>&ldquo;ubah kipas ke performance 30 menit&rdquo;</em>,{" "}
            <em>&ldquo;cas full dulu 2 jam&rdquo;</em>,{" "}
            <em>&ldquo;kalau baterai 100% tunggu 1 jam pindah balanced&rdquo;</em>, atau{" "}
            <em>&ldquo;balik otomatis&rdquo;</em>.
          </p>
        )}
      </div>

      <div className="mt-3 rounded-xl border border-blue-200 bg-blue-50/70 p-3">
        <div className="flex items-start justify-between gap-2">
          <div>
            <p className="text-xs font-semibold text-slate-800">
              Samsung Magician
            </p>
            <p className="text-[10px] text-slate-500">
              {status?.samsungMagician.driveName ??
                (status?.samsungMagician.installed
                  ? "Mencari Samsung SSD..."
                  : "Tidak terpasang")}
            </p>
          </div>
          <span className="rounded-full bg-white px-2 py-1 text-[9px] font-semibold text-blue-700">
            {formatSamsungMode(status?.samsungMagician.currentMode)}
          </span>
        </div>

        <div className="mt-2 grid grid-cols-2 gap-2">
          <StatusCard
            label="Suhu SSD"
            value={
              status?.samsungMagician.temperatureCelsius === null ||
              status?.samsungMagician.temperatureCelsius === undefined
                ? "Tidak tersedia"
                : `${status.samsungMagician.temperatureCelsius.toFixed(1)} C`
            }
            warning={
              (status?.samsungMagician.temperatureCelsius ?? 0) >=
              draft.samsungMaxPerformanceTemperature
            }
            detail={
              status?.samsungMagician.warningTemperatureCelsius
                ? `Warning ${status.samsungMagician.warningTemperatureCelsius.toFixed(0)} C`
                : "LibreHardwareMonitor NVMe"
            }
          />
          <StatusCard
            label="Beban SSD"
            value={formatPercent(
              status?.samsungMagician.activityPercent,
            )}
            warning={
              (status?.samsungMagician.activityPercent ?? 0) >=
              draft.samsungHighLoadPercent
            }
            detail={formatStorageThroughput(status)}
          />
        </div>

        <p className="mt-2 text-[10px] leading-relaxed text-slate-600">
          Rekomendasi:{" "}
          <strong>
            {formatSamsungMode(
              status?.samsungMagician.recommendedMode,
            )}
          </strong>
          . {status?.samsungMagician.recommendationReason}
        </p>

        <label className="mt-2 flex items-center justify-between rounded-lg bg-white p-2">
          <span>
            <span className="block text-[10px] font-semibold text-slate-700">
              Optimasi SSD otomatis
            </span>
            <span className="block text-[9px] text-slate-400">
              Cooldown 30 menit dan beban harus bertahan.
            </span>
          </span>
          <input
            type="checkbox"
            checked={draft.samsungAutomationEnabled}
            onChange={(event) =>
              setDraft((current) => ({
                ...current,
                samsungAutomationEnabled: event.target.checked,
              }))
            }
            className="h-4 w-4 accent-blue-600"
          />
        </label>

        <label className="mt-2 flex items-center justify-between rounded-lg bg-white p-2">
          <span>
            <span className="block text-[10px] font-semibold text-slate-700">
              Notifikasi mode Performance
            </span>
            <span className="block text-[9px] text-slate-400">
              Beri tahu saat beban kerja layak memakai Performance.
            </span>
          </span>
          <input
            type="checkbox"
            checked={draft.samsungPerformanceNotificationsEnabled}
            onChange={(event) =>
              setDraft((current) => ({
                ...current,
                samsungPerformanceNotificationsEnabled:
                  event.target.checked,
              }))
            }
            className="h-4 w-4 accent-blue-600"
          />
        </label>

        <div className="mt-2 grid grid-cols-3 gap-2">
          <NumberField
            label="Beban tinggi"
            value={draft.samsungHighLoadPercent}
            suffix="%"
            onChange={(value) =>
              updateNumber("samsungHighLoadPercent", value)
            }
          />
          <NumberField
            label="Idle"
            value={draft.samsungIdleLoadPercent}
            suffix="%"
            onChange={(value) =>
              updateNumber("samsungIdleLoadPercent", value)
            }
          />
          <NumberField
            label="Suhu maks"
            value={draft.samsungMaxPerformanceTemperature}
            suffix="C"
            onChange={(value) =>
              updateNumber(
                "samsungMaxPerformanceTemperature",
                value,
              )
            }
          />
        </div>

        <ControlGroup label="Atur mode manual">
          <ControlButton
            active={
              status?.samsungMagician.currentMode === "performance"
            }
            disabled={
              isBusy ||
              !status?.samsungMagician.installed ||
              !status?.samsungMagician.serviceRunning
            }
            onClick={() => onSetSamsungMode("performance")}
          >
            Performance
          </ControlButton>
          <ControlButton
            active={status?.samsungMagician.currentMode === "balanced"}
            disabled={
              isBusy ||
              !status?.samsungMagician.installed ||
              !status?.samsungMagician.serviceRunning
            }
            onClick={() => onSetSamsungMode("balanced")}
          >
            Balanced
          </ControlButton>
          <ControlButton
            active={
              status?.samsungMagician.currentMode === "power-saving"
            }
            disabled={
              isBusy ||
              !status?.samsungMagician.installed ||
              !status?.samsungMagician.serviceRunning
            }
            onClick={() => onSetSamsungMode("power-saving")}
          >
            Hemat
          </ControlButton>
        </ControlGroup>

        {status?.samsungMagician.restartMayBeRequired && (
          <p className="mt-2 rounded-lg bg-amber-50 p-2 text-[9px] text-amber-700">
            Mode Performance telah diminta. Samsung Magician mungkin meminta
            restart Windows untuk mengaktifkannya sepenuhnya.
          </p>
        )}

        <button
          type="button"
          disabled={isBusy || !status?.samsungMagician.installed}
          onClick={onOpenSamsungMagician}
          className="mt-2 w-full rounded-lg border border-blue-200 bg-white py-2 text-[10px] font-semibold text-blue-700 disabled:opacity-50"
        >
          Buka Samsung Magician
        </button>
      </div>

      {/* Task Manager & Microsoft PC Manager Cooperation (Permission-Gated) */}
      <div className="mt-3 rounded-xl border border-sky-200 bg-sky-50/70 p-3">
        <div className="flex items-start justify-between gap-2">
          <div>
            <p className="text-xs font-semibold text-slate-800">
              Task Manager &amp; Microsoft PC Manager
            </p>
            <p className="text-[10px] text-slate-500">
              {tmSnapshot?.pcManager.installed
                ? `PC Manager terpasang · Service ${tmSnapshot.pcManager.serviceRunning ? "Aktif" : "Mati"}`
                : "Mendeteksi Microsoft PC Manager..."}
              {tmSnapshot?.systemDriveFreeGb !== null &&
              tmSnapshot?.systemDriveFreeGb !== undefined
                ? ` · C: bebas ${tmSnapshot.systemDriveFreeGb} GB`
                : ""}
            </p>
          </div>
          <button
            type="button"
            disabled={tmLoading}
            onClick={() => void loadTaskManager(true)}
            className="rounded-lg border border-sky-200 bg-white px-2 py-1 text-[9px] font-semibold text-sky-700 hover:bg-sky-50 disabled:opacity-50"
          >
            {tmLoading ? "..." : "Segarkan"}
          </button>
        </div>

        <div className="mt-2 grid grid-cols-2 gap-1.5">
          <button
            type="button"
            disabled={bridgeBusy}
            onClick={() => void handleOpenPcManager()}
            className="rounded-lg border border-sky-200 bg-white px-2 py-1.5 text-[10px] font-semibold text-sky-700 hover:bg-sky-50 disabled:opacity-50"
          >
            Buka PC Manager
          </button>
          <button
            type="button"
            onClick={() =>
              void window.assistant?.openTaskManager().then(setPcmFeedback)
            }
            className="rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-[10px] font-semibold text-slate-700 hover:bg-slate-50"
          >
            Buka Task Manager
          </button>
          <button
            type="button"
            disabled={boostBusy}
            onClick={() => void handleRunPcBoost()}
            className="rounded-lg bg-sky-600 px-2 py-1.5 text-[10px] font-semibold text-white hover:bg-sky-700 disabled:opacity-50"
          >
            {boostBusy ? "Boosting..." : "⚡ Boost PC (RAM + Temp)"}
          </button>
          <button
            type="button"
            onClick={() => {
              void window.assistant
                ?.requestApproval({
                  actionType: "clean_temp_files",
                  title: "Hapus File Temp & Buka Microsoft PC Manager",
                  target: `${tmSnapshot?.tempJunkMb ?? 0} MB (${tmSnapshot?.tempJunkFiles ?? 0} file)`,
                  reason:
                    "Membersihkan folder %TEMP% dan membuka Microsoft PC Manager. Membutuhkan izin Anda.",
                  risk: "medium",
                  viaPcManager: true,
                  payload: {},
                })
                .then(() =>
                  setPcmFeedback(
                    "Permintaan izin penghapusan temp dikirim ke banner izin di chat.",
                  ),
                );
            }}
            className="rounded-lg border border-amber-300 bg-amber-50 px-2 py-1.5 text-[10px] font-semibold text-amber-800 hover:bg-amber-100"
          >
            Temp {tmSnapshot?.tempJunkMb ?? 0} MB (Izin)
          </button>
        </div>

        {pcmFeedback && (
          <p className="mt-1.5 text-[10px] text-sky-800">{pcmFeedback}</p>
        )}

        {/* Sub-tabs: Top Proses | Startup | Uninstall Apps */}
        <div className="mt-2.5 grid grid-cols-3 gap-1">
          {[
            { id: "processes" as const, label: "Proses" },
            { id: "startup" as const, label: "Startup" },
            { id: "apps" as const, label: "Uninstall (Izin)" },
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => {
                setTmTab(tab.id);
                if (tab.id === "apps" && installedApps.length === 0) {
                  void handleSearchApps();
                }
              }}
              className={`rounded-lg px-2 py-1 text-[10px] font-semibold transition ${
                tmTab === tab.id
                  ? "bg-slate-900 text-white"
                  : "bg-white text-slate-600 hover:bg-slate-100"
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {tmTab === "processes" && (
          <div className="mt-2 max-h-40 space-y-1 overflow-y-auto">
            {(tmSnapshot?.topProcesses ?? []).slice(0, 8).map((proc) => (
              <div
                key={proc.pid}
                className="flex items-center justify-between gap-2 rounded-lg bg-white px-2 py-1.5 text-[10px]"
              >
                <div className="min-w-0">
                  <p className="truncate font-semibold text-slate-800">
                    {proc.name}{" "}
                    <span className="font-normal text-slate-400">
                      ({proc.memoryMb} MB · {proc.priority})
                    </span>
                  </p>
                  {proc.windowTitle && (
                    <p className="truncate text-[9px] text-slate-400">
                      {proc.windowTitle}
                    </p>
                  )}
                </div>
                {proc.protected ? (
                  <span className="shrink-0 rounded bg-slate-100 px-1.5 py-0.5 text-[9px] text-slate-500">
                    Sistem
                  </span>
                ) : (
                  <div className="flex shrink-0 gap-1">
                    <button
                      type="button"
                      onClick={() =>
                        void window.assistant
                          ?.requestApproval({
                            actionType: "set_process_priority",
                            title: "Turunkan Prioritas (BelowNormal)",
                            target: `${proc.name} (PID ${proc.pid})`,
                            reason:
                              "Mengurangi beban CPU proses ini agar aplikasi utama lebih lancar.",
                            risk: "low",
                            payload: {
                              pid: proc.pid,
                              processName: proc.name,
                              priority: "BelowNormal",
                            },
                          })
                          .then(() =>
                            setPcmFeedback(
                              `Permintaan izin ubah prioritas ${proc.name} dikirim ke banner izin.`,
                            ),
                          )
                      }
                      className="rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-[9px] font-semibold text-slate-600 hover:bg-slate-100"
                      title="Minta izin turunkan prioritas"
                    >
                      Prio↓
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        void window.assistant
                          ?.requestApproval({
                            actionType: "end_process",
                            title: "Tutup Proses (Task Manager)",
                            target: `${proc.name} (PID ${proc.pid})`,
                            reason:
                              "Menutup aplikasi/proses ini untuk membebaskan RAM & CPU.",
                            risk: "medium",
                            payload: { pid: proc.pid, processName: proc.name },
                          })
                          .then(() =>
                            setPcmFeedback(
                              `Permintaan izin tutup ${proc.name} dikirim ke banner izin.`,
                            ),
                          )
                      }
                      className="rounded border border-red-200 bg-red-50 px-1.5 py-0.5 text-[9px] font-semibold text-red-600 hover:bg-red-100"
                      title="Minta izin tutup proses"
                    >
                      Tutup
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}

        {tmTab === "startup" && (
          <div className="mt-2 max-h-40 space-y-1 overflow-y-auto">
            {(tmSnapshot?.startupApps ?? []).length === 0 ? (
              <p className="text-[10px] text-slate-500">
                Tidak ada startup app terbaca.
              </p>
            ) : (
              tmSnapshot!.startupApps.map((entry) => (
                <div
                  key={`${entry.location}-${entry.name}`}
                  className="flex items-center justify-between gap-2 rounded-lg bg-white px-2 py-1.5 text-[10px]"
                >
                  <div className="min-w-0">
                    <p className="truncate font-semibold text-slate-800">
                      {entry.name}
                    </p>
                    <p className="truncate text-[9px] text-slate-400">
                      {entry.location}
                    </p>
                  </div>
                  {entry.canDisableSafely ? (
                    <button
                      type="button"
                      onClick={() =>
                        void window.assistant
                          ?.requestApproval({
                            actionType: "disable_startup_app",
                            title: "Nonaktifkan Aplikasi Startup",
                            target: entry.name,
                            reason:
                              "Mempercepat booting Windows (backup tersimpan lokal).",
                            risk: "medium",
                            payload: { appName: entry.name },
                          })
                          .then(() =>
                            setPcmFeedback(
                              `Permintaan izin nonaktifkan startup ${entry.name} dikirim.`,
                            ),
                          )
                      }
                      className="shrink-0 rounded border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-[9px] font-semibold text-amber-800 hover:bg-amber-100"
                    >
                      Matikan (Izin)
                    </button>
                  ) : (
                    <span className="shrink-0 text-[9px] text-slate-400">
                      HKLM
                    </span>
                  )}
                </div>
              ))
            )}
          </div>
        )}

        {tmTab === "apps" && (
          <div className="mt-2 space-y-1.5">
            <div className="flex gap-1.5">
              <input
                value={appQuery}
                onChange={(e) => setAppQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void handleSearchApps();
                }}
                placeholder="Cari aplikasi untuk uninstall..."
                className="min-w-0 flex-1 rounded-lg border border-slate-200 bg-white px-2 py-1 text-[10px] text-slate-800 outline-none focus:border-sky-400"
              />
              <button
                type="button"
                onClick={() => void handleSearchApps()}
                className="rounded-lg bg-slate-800 px-2.5 py-1 text-[10px] font-semibold text-white"
              >
                Cari
              </button>
            </div>
            <p className="text-[9px] text-amber-700">
              🛡️ Semua uninstall wajib persetujuan Anda dulu dan diarahkan aman lewat Microsoft PC Manager.
            </p>
            <div className="max-h-36 space-y-1 overflow-y-auto">
              {installedApps.slice(0, 15).map((appItem) => (
                <div
                  key={`${appItem.source}-${appItem.name}`}
                  className="flex items-center justify-between gap-2 rounded-lg bg-white px-2 py-1.5 text-[10px]"
                >
                  <div className="min-w-0">
                    <p className="truncate font-semibold text-slate-800">
                      {appItem.name}
                    </p>
                    <p className="truncate text-[9px] text-slate-400">
                      {appItem.publisher || appItem.source}
                      {appItem.sizeMb ? ` · ${appItem.sizeMb} MB` : ""}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      void window.assistant
                        ?.requestApproval({
                          actionType: "uninstall_app",
                          title: "Uninstall Aplikasi via Microsoft PC Manager",
                          target: appItem.name,
                          reason:
                            "Menghapus aplikasi lewat Microsoft PC Manager App Management. Membutuhkan izin eksplisit Anda.",
                          risk: "high",
                          viaPcManager: true,
                          payload: { appName: appItem.name },
                        })
                        .then(() =>
                          setPcmFeedback(
                            `Permintaan izin uninstall "${appItem.name}" dikirim ke banner izin di chat.`,
                          ),
                        )
                    }
                    className="shrink-0 rounded border border-red-200 bg-red-50 px-1.5 py-0.5 text-[9px] font-semibold text-red-700 hover:bg-red-100"
                  >
                    Uninstall (Izin)
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Auto Battery Health Protection (Full -> Balanced) */}
      <div className="mt-3 rounded-xl border border-emerald-200 bg-emerald-50/60 p-3">
        <label className="flex items-center justify-between gap-2">
          <span>
            <span className="block text-xs font-semibold text-slate-800">
              Baterai otomatis (Full → Balanced)
            </span>
            <span className="block text-[10px] text-slate-500">
              Otomatis pindah ke Balanced (80%) saat baterai 100%, main game, atau kerja beban berat.
            </span>
          </span>
          <input
            type="checkbox"
            checked={draft.autoBatteryProtectionEnabled}
            onChange={(event) =>
              setDraft((current) => ({
                ...current,
                autoBatteryProtectionEnabled: event.target.checked,
              }))
            }
            className="h-4 w-4 shrink-0 accent-emerald-600"
          />
        </label>

        {draft.autoBatteryProtectionEnabled && (
          <div className="mt-2 space-y-2 border-t border-emerald-200/70 pt-2">
            <div>
              <p className="mb-1 text-[10px] font-semibold text-slate-700">
                Jeda saat baterai penuh 100% sebelum ke Balanced:
              </p>
              <div className="grid grid-cols-4 gap-1">
                {[
                  { min: 0, label: "Langsung" },
                  { min: 15, label: "15 mnt" },
                  { min: 30, label: "30 mnt" },
                  { min: 60, label: "1 jam" },
                ].map((opt) => (
                  <button
                    key={opt.min}
                    type="button"
                    onClick={() =>
                      setDraft((current) => ({
                        ...current,
                        batteryFullHoldMinutes: opt.min,
                      }))
                    }
                    className={`rounded-lg border px-1.5 py-1 text-[10px] font-semibold transition ${
                      draft.batteryFullHoldMinutes === opt.min
                        ? "border-emerald-600 bg-emerald-600 text-white"
                        : "border-emerald-200 bg-white text-slate-600 hover:bg-emerald-50"
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <label className="flex items-center justify-between rounded-lg bg-white p-2">
              <span>
                <span className="block text-[10px] font-semibold text-slate-700">
                  Otomatis Balanced saat Game / Kerja Berat
                </span>
                <span className="block text-[9px] text-slate-500">
                  Tanpa perlu daftar aplikasi manual di profil.
                </span>
              </span>
              <input
                type="checkbox"
                checked={draft.batteryBalancedOnHeavyLoad}
                onChange={(event) =>
                  setDraft((current) => ({
                    ...current,
                    batteryBalancedOnHeavyLoad: event.target.checked,
                  }))
                }
                className="h-4 w-4 accent-emerald-600"
              />
            </label>
          </div>
        )}
      </div>

      <div className="mt-3 rounded-xl border border-slate-200 bg-white p-3">
        <label className="flex items-center justify-between">
          <span>
            <span className="block text-xs font-semibold text-slate-800">
              Fan adaptif otomatis
            </span>
            <span className="block text-[10px] text-slate-500">
              Otomatis 3 tingkat: Whisper saat dingin &amp; ringan, Standard saat normal, dan Performance saat panas atau beban berat.
            </span>
          </span>
          <input
            type="checkbox"
            checked={draft.enabled}
            onChange={(event) =>
              setDraft((current) => ({
                ...current,
                enabled: event.target.checked,
              }))
            }
            className="h-4 w-4 shrink-0 accent-indigo-600"
          />
        </label>

        {draft.enabled && (
          <label className="mt-2 flex items-center justify-between border-t border-slate-100 pt-2">
            <span className="text-[10px] text-slate-600">
              Naikkan kipas otomatis berdasarkan beban game &amp; multitasking (tanpa list profil)
            </span>
            <input
              type="checkbox"
              checked={draft.adaptiveFanByWorkload}
              onChange={(event) =>
                setDraft((current) => ({
                  ...current,
                  adaptiveFanByWorkload: event.target.checked,
                }))
              }
              className="h-3.5 w-3.5 shrink-0 accent-indigo-600"
            />
          </label>
        )}
      </div>

      <label className="mt-2 flex items-center justify-between rounded-xl border border-slate-200 bg-white p-3">
        <span>
          <span className="block text-xs font-semibold text-slate-800">
            Ringankan RAM otomatis
          </span>
          <span className="block text-[10px] text-slate-500">
            Trim proses background besar saat RAM melewati ambang.
          </span>
        </span>
        <input
          type="checkbox"
          checked={draft.memoryCleanupEnabled}
          onChange={(event) =>
            setDraft((current) => ({
              ...current,
              memoryCleanupEnabled: event.target.checked,
            }))
          }
          className="h-4 w-4 accent-indigo-600"
        />
      </label>

      <label className="mt-2 flex items-center justify-between rounded-xl border border-slate-200 bg-white p-3">
        <span>
          <span className="block text-xs font-semibold text-slate-800">
            Sinkron 2 arah G-Helper ↔ MyASUS
          </span>
          <span className="block text-[10px] text-slate-500">
            Jaga mode kipas &amp; batas baterai tetap sinkron tanpa bentrok antar aplikasi ASUS.
          </span>
        </span>
        <input
          type="checkbox"
          checked={draft.ghelperSyncEnabled}
          onChange={(event) =>
            setDraft((current) => ({
              ...current,
              ghelperSyncEnabled: event.target.checked,
            }))
          }
          className="h-4 w-4 accent-indigo-600"
        />
      </label>

      <label className="mt-2 flex items-center justify-between rounded-xl border border-slate-200 bg-white p-3">
        <span>
          <span className="block text-xs font-semibold text-slate-800">
            Auto Refresh Rate OLED (60 ↔ 120 Hz)
          </span>
          <span className="block text-[10px] text-slate-500">
            Otomatis 120 Hz saat colok charger dan turun ke 60 Hz saat baterai (ala ROG Panel Power Saver).
          </span>
        </span>
        <input
          type="checkbox"
          checked={draft.autoRefreshRateEnabled}
          onChange={(event) =>
            setDraft((current) => ({
              ...current,
              autoRefreshRateEnabled: event.target.checked,
            }))
          }
          className="h-4 w-4 accent-indigo-600"
        />
      </label>

      <div className="mt-2 grid grid-cols-3 gap-2">
        <NumberField
          label="Panas"
          value={draft.hotTemperature}
          suffix="C"
          onChange={(value) => updateNumber("hotTemperature", value)}
        />
        <NumberField
          label="Normal"
          value={draft.normalTemperature}
          suffix="C"
          onChange={(value) => updateNumber("normalTemperature", value)}
        />
        <NumberField
          label="RAM cleanup"
          value={draft.memoryWarningPercent}
          suffix="%"
          onChange={(value) => updateNumber("memoryWarningPercent", value)}
        />
      </div>

      <button
        type="button"
        disabled={isBusy}
        onClick={() => onSaveSettings(draft)}
        className="mt-2 w-full rounded-lg bg-slate-900 py-2 text-xs font-semibold text-white disabled:opacity-60"
      >
        Simpan otomatisasi
      </button>

      <button
        type="button"
        disabled={isBusy}
        onClick={onFreeUpMemory}
        className="mt-2 w-full rounded-lg border border-indigo-200 bg-indigo-50 py-2 text-xs font-semibold text-indigo-700 disabled:opacity-60"
      >
        Ringankan RAM sekarang
      </button>

      {/* Split Independent Control Modes: Mode Kipas (Auto/Manual) & Mode Baterai (Auto/Manual) */}
      <div className="mt-3 rounded-xl border border-indigo-200 bg-white p-3">
        <div className="flex items-center justify-between gap-2">
          <div>
            <p className="text-xs font-semibold text-slate-800">
              Mode Kontrol Terpisah (Omni ↔ G-Helper)
            </p>
            <p className="text-[10px] text-slate-500">
              Atur mode Otomatis atau Manual secara independen untuk Kipas dan Baterai.
            </p>
          </div>
          <span
            className={`shrink-0 rounded-full px-2 py-0.5 text-[9px] font-bold ${
              status?.ghelperLiveConnected
                ? "bg-emerald-100 text-emerald-700"
                : "bg-slate-100 text-slate-500"
            }`}
          >
            {status?.ghelperLiveConnected ? "Live IPC ●" : "Standby"}
          </span>
        </div>

        {/* Row 1: Mode Kipas */}
        <div className="mt-2.5 rounded-lg border border-slate-200/80 bg-slate-50/70 p-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold text-slate-800">
              🌀 Mode Kipas
            </span>
            <span className="text-[10px] text-slate-500">
              {(status?.fanControlMode ?? status?.controlMode) === "manual"
                ? "Kipas dikunci sesuai pilihanmu"
                : "Adaptif sesuai suhu & beban"}
            </span>
          </div>
          <div className="mt-1.5 grid grid-cols-2 gap-1.5">
            <button
              type="button"
              disabled={isBusy || bridgeBusy}
              onClick={() => void handleSetControlMode("auto", "fan")}
              className={`rounded-lg py-1.5 text-[11px] font-semibold transition ${
                (status?.fanControlMode ?? status?.controlMode) !== "manual"
                  ? "bg-emerald-600 text-white"
                  : "border border-slate-300 bg-white text-slate-700 hover:bg-slate-100"
              }`}
            >
              🤖 Otomatis
            </button>
            <button
              type="button"
              disabled={isBusy || bridgeBusy}
              onClick={() => void handleSetControlMode("manual", "fan")}
              className={`rounded-lg py-1.5 text-[11px] font-semibold transition ${
                (status?.fanControlMode ?? status?.controlMode) === "manual"
                  ? "bg-amber-600 text-white"
                  : "border border-slate-300 bg-white text-slate-700 hover:bg-slate-100"
              }`}
            >
              🎛️ Manual
            </button>
          </div>
        </div>

        {/* Row 2: Mode Baterai */}
        <div className="mt-2 rounded-lg border border-slate-200/80 bg-slate-50/70 p-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold text-slate-800">
              🔋 Mode Baterai
            </span>
            <span className="text-[10px] text-slate-500">
              {(status?.batteryControlMode ?? status?.controlMode) === "manual"
                ? "Batas cas dikunci sesuai pilihanmu"
                : "Proteksi 80% / Full adaptif"}
            </span>
          </div>
          <div className="mt-1.5 grid grid-cols-2 gap-1.5">
            <button
              type="button"
              disabled={isBusy || bridgeBusy}
              onClick={() => void handleSetControlMode("auto", "battery")}
              className={`rounded-lg py-1.5 text-[11px] font-semibold transition ${
                (status?.batteryControlMode ?? status?.controlMode) !== "manual"
                  ? "bg-emerald-600 text-white"
                  : "border border-slate-300 bg-white text-slate-700 hover:bg-slate-100"
              }`}
            >
              🤖 Otomatis
            </button>
            <button
              type="button"
              disabled={isBusy || bridgeBusy}
              onClick={() => void handleSetControlMode("manual", "battery")}
              className={`rounded-lg py-1.5 text-[11px] font-semibold transition ${
                (status?.batteryControlMode ?? status?.controlMode) === "manual"
                  ? "bg-amber-600 text-white"
                  : "border border-slate-300 bg-white text-slate-700 hover:bg-slate-100"
              }`}
            >
              🎛️ Manual
            </button>
          </div>
        </div>
      </div>

      {/* PC Boost & Microsoft PC Manager Quick Card (2-Way Synced with G-Helper) */}
      <div className="mt-3 rounded-xl border border-emerald-200 bg-gradient-to-br from-emerald-50/90 to-sky-50/80 p-3">
        <div className="flex items-center justify-between gap-2">
          <div>
            <p className="text-xs font-semibold text-slate-900">
              ⚡ PC Boost &amp; Microsoft PC Manager
            </p>
            <p className="text-[10px] text-slate-600">
              RAM {status ? `${status.memoryUsedPercent}%` : "-"} · Temp{" "}
              {tmSnapshot ? `${tmSnapshot.tempJunkMb} MB` : "..."} ·{" "}
              {status?.pcManager?.installed
                ? `PC Manager ${status.pcManager.serviceRunning || status.pcManager.appOpen ? "Aktif" : "Siap"}`
                : "Native Boost"}
            </p>
          </div>
          <span
            className={`shrink-0 rounded-full px-2 py-0.5 text-[9px] font-bold ${
              status?.pcManager?.serviceRunning || status?.pcManager?.appOpen
                ? "bg-emerald-100 text-emerald-700"
                : "bg-slate-100 text-slate-500"
            }`}
          >
            {status?.pcManager?.serviceRunning || status?.pcManager?.appOpen
              ? "PC Manager ●"
              : "Sync Ready"}
          </span>
        </div>
        <div className="mt-2 grid grid-cols-2 gap-1.5">
          <button
            type="button"
            disabled={isBusy || boostBusy}
            onClick={() => void handleRunPcBoost()}
            className="rounded-lg bg-emerald-600 py-2 text-[11px] font-bold text-white shadow-sm transition hover:bg-emerald-700 disabled:opacity-50"
          >
            {boostBusy ? "Sedang Boost..." : "⚡ Boost PC Sekarang"}
          </button>
          <button
            type="button"
            disabled={isBusy || bridgeBusy}
            onClick={() => void handleOpenPcManager()}
            className="rounded-lg border border-sky-300 bg-white py-2 text-[11px] font-semibold text-sky-700 transition hover:bg-sky-50 disabled:opacity-50"
          >
            Buka PC Manager
          </button>
        </div>
        {status?.lastBoost && (
          <p className="mt-1.5 rounded-lg bg-white/80 px-2 py-1 text-[9.5px] leading-snug text-slate-700">
            {status.lastBoost.message}
          </p>
        )}
      </div>

      <ControlGroup label={`Fan: ${status?.fanMode ?? "-"}`}>
        <ControlButton
          active={status?.fanMode === "whisper"}
          disabled={isBusy}
          onClick={() => onSetFanMode("whisper")}
        >
          Whisper
        </ControlButton>
        <ControlButton
          active={status?.fanMode === "standard"}
          disabled={isBusy}
          onClick={() => onSetFanMode("standard")}
        >
          Standard
        </ControlButton>
        <ControlButton
          active={status?.fanMode === "performance"}
          disabled={isBusy}
          onClick={() => onSetFanMode("performance")}
        >
          Performance
        </ControlButton>
      </ControlGroup>

      <ControlGroup label={`Battery Charge Limit: ${batterySlider}%`}>
        <ControlButton
          active={batterySlider >= 95}
          disabled={isBusy}
          onClick={() => onSetBatteryMode("full")}
        >
          100%
        </ControlButton>
        <ControlButton
          active={batterySlider >= 70 && batterySlider < 95}
          disabled={isBusy}
          onClick={() => onSetBatteryMode("balanced")}
        >
          80%
        </ControlButton>
        <ControlButton
          active={batterySlider < 70}
          disabled={isBusy}
          onClick={() => onSetBatteryMode("lifespan")}
        >
          60%
        </ControlButton>
      </ControlGroup>
      <div className="mt-1.5 flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5">
        <span className="text-[9.5px] font-medium text-slate-500">40%</span>
        <input
          type="range"
          min={40}
          max={100}
          step={5}
          value={batterySlider}
          disabled={isBusy || bridgeBusy}
          onChange={(e) => setBatterySlider(Number(e.target.value))}
          onMouseUp={async () => {
            if (!window.assistant?.setBatteryLimit) return;
            setBridgeBusy(true);
            try {
              const msg = await window.assistant.setBatteryLimit(batterySlider);
              setBridgeFeedback(msg);
              onSystemChanged?.();
            } finally {
              setBridgeBusy(false);
            }
          }}
          onTouchEnd={async () => {
            if (!window.assistant?.setBatteryLimit) return;
            setBridgeBusy(true);
            try {
              const msg = await window.assistant.setBatteryLimit(batterySlider);
              setBridgeFeedback(msg);
              onSystemChanged?.();
            } finally {
              setBridgeBusy(false);
            }
          }}
          className="h-1.5 flex-1 cursor-pointer accent-sky-600"
        />
        <span className="w-8 text-right text-[10px] font-bold text-slate-700">
          {batterySlider}%
        </span>
      </div>

      {/* Ekosistem ASUS: G-Helper 2-Way Sync, OLED 60/120 Hz & AI Studio Camera */}
      <div className="mt-3 rounded-xl border border-sky-200 bg-sky-50/70 p-3">
        <div className="flex items-start justify-between gap-2">
          <div>
            <p className="text-xs font-semibold text-slate-800">
              Ekosistem ASUS &amp; Layar OLED
            </p>
            <p className="text-[10px] text-slate-500">
              {status?.ghelper?.installed
                ? `G-Helper ${status.ghelper.running ? "Aktif" : "Terpasang"} · Sync ${status.ghelper.syncEnabled ? "ON" : "OFF"}`
                : "G-Helper belum terdeteksi"}
              {status?.display?.currentHz
                ? ` · Layar ${status.display.currentHz} Hz`
                : ""}
            </p>
          </div>
          <button
            type="button"
            disabled={isBusy || bridgeBusy}
            onClick={async () => {
              if (!window.assistant?.syncGHelper) return;
              setBridgeBusy(true);
              setBridgeFeedback("");
              try {
                const res = await window.assistant.syncGHelper();
                setBridgeFeedback(res.message);
                onSystemChanged?.();
              } catch (err) {
                setBridgeFeedback(
                  err instanceof Error ? err.message : "Sinkronisasi G-Helper gagal.",
                );
              } finally {
                setBridgeBusy(false);
              }
            }}
            className="rounded-lg border border-sky-300 bg-white px-2 py-1 text-[10px] font-semibold text-sky-700 hover:bg-sky-100 disabled:opacity-60"
          >
            Sync 3 Arah
          </button>
        </div>

        {(status?.display?.supportedHz?.length ?? 0) >= 2 && (
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            <span className="text-[10px] font-medium text-slate-600">
              Screen:
            </span>
            <button
              type="button"
              disabled={isBusy || bridgeBusy}
              onClick={async () => {
                if (!window.assistant?.setAutoRefreshRate) return;
                setBridgeBusy(true);
                setBridgeFeedback("");
                try {
                  const next = !status?.display?.autoRefreshRateEnabled;
                  const msg = await window.assistant.setAutoRefreshRate(next);
                  setBridgeFeedback(msg);
                  onSystemChanged?.();
                } finally {
                  setBridgeBusy(false);
                }
              }}
              className={`rounded-md px-2 py-1 text-[10px] font-semibold transition ${
                status?.display?.autoRefreshRateEnabled
                  ? "bg-emerald-600 text-white"
                  : "border border-slate-300 bg-white text-slate-700 hover:bg-slate-100"
              }`}
            >
              Auto
            </button>
            {status!.display!.supportedHz.map((hz) => (
              <button
                key={hz}
                type="button"
                disabled={isBusy || bridgeBusy}
                onClick={async () => {
                  if (!window.assistant?.setDisplayRefreshRate) return;
                  setBridgeBusy(true);
                  setBridgeFeedback("");
                  try {
                    const res = await window.assistant.setDisplayRefreshRate(hz);
                    setBridgeFeedback(res.message);
                    onSystemChanged?.();
                  } catch (err) {
                    setBridgeFeedback(
                      err instanceof Error
                        ? err.message
                        : "Gagal mengubah refresh rate.",
                    );
                  } finally {
                    setBridgeBusy(false);
                  }
                }}
                className={`rounded-md px-2 py-1 text-[10px] font-semibold transition ${
                  status?.display?.currentHz === hz &&
                  !status?.display?.autoRefreshRateEnabled
                    ? "bg-sky-600 text-white"
                    : status?.display?.currentHz === hz
                      ? "border border-sky-400 bg-sky-50 text-sky-700"
                      : "border border-slate-300 bg-white text-slate-700 hover:bg-slate-100"
                }`}
              >
                {hz} Hz
              </button>
            ))}
          </div>
        )}

        <div className="mt-2 grid grid-cols-2 gap-1.5">
          <button
            type="button"
            disabled={isBusy || bridgeBusy || !status?.ghelper?.installed}
            onClick={async () => {
              if (!window.assistant?.openGHelper) return;
              setBridgeBusy(true);
              setBridgeFeedback("");
              try {
                setBridgeFeedback(await window.assistant.openGHelper());
                onSystemChanged?.();
              } catch (err) {
                setBridgeFeedback(
                  err instanceof Error ? err.message : "Gagal membuka G-Helper.",
                );
              } finally {
                setBridgeBusy(false);
              }
            }}
            className="rounded-lg border border-slate-300 bg-white py-1.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-50"
          >
            Buka G-Helper
          </button>
          <button
            type="button"
            disabled={isBusy || bridgeBusy || !status?.aiStudioCamera?.installed}
            onClick={async () => {
              if (!window.assistant?.openAiStudioCamera) return;
              setBridgeBusy(true);
              setBridgeFeedback("");
              try {
                setBridgeFeedback(await window.assistant.openAiStudioCamera());
                onSystemChanged?.();
              } catch (err) {
                setBridgeFeedback(
                  err instanceof Error
                    ? err.message
                    : "Gagal membuka AI Studio Camera.",
                );
              } finally {
                setBridgeBusy(false);
              }
            }}
            className="rounded-lg border border-violet-300 bg-violet-50 py-1.5 text-[11px] font-semibold text-violet-700 hover:bg-violet-100 disabled:opacity-50"
          >
            {status?.aiStudioCamera?.running
              ? "AI Camera ● Aktif"
              : "Buka AI Studio Camera"}
          </button>
        </div>

        {/* Full MyASUS + OLED Care + Input + Keyboard Sleep + AI Camera Controls (2-Way Synced with G-Helper) */}
        {status?.myasus && (
          <div className="mt-2.5 space-y-2 border-t border-sky-200/80 pt-2.5">
            <p className="text-[11px] font-semibold text-slate-800">
              Kontrol MyASUS &amp; OLED Care (Sinkron 2 Arah)
            </p>

            {/* Quick Toggles Grid */}
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                disabled={bridgeBusy}
                onClick={() =>
                  void applyMyAsus({
                    touchpadEnabled: !status.myasus!.touchpadEnabled,
                  })
                }
                className={`rounded-lg border px-2 py-1.5 text-[10px] font-semibold transition ${
                  status.myasus.touchpadEnabled
                    ? "border-emerald-300 bg-emerald-50 text-emerald-800"
                    : "border-red-300 bg-red-50 text-red-700"
                }`}
              >
                Touchpad: {status.myasus.touchpadEnabled ? "Unlock" : "Locked"}
              </button>
              <button
                type="button"
                disabled={bridgeBusy}
                onClick={() =>
                  void applyMyAsus({ fnLock: !status.myasus!.fnLock })
                }
                className={`rounded-lg border px-2 py-1.5 text-[10px] font-semibold transition ${
                  status.myasus.fnLock
                    ? "border-sky-400 bg-sky-600 text-white"
                    : "border-slate-300 bg-white text-slate-700"
                }`}
              >
                Fn Key: {status.myasus.fnLock ? "Locked Fn" : "Normal Fn"}
              </button>
              <button
                type="button"
                disabled={bridgeBusy}
                onClick={() =>
                  void applyMyAsus({
                    tru2lifeEnabled: !status.myasus!.tru2lifeEnabled,
                  })
                }
                className={`rounded-lg border px-2 py-1.5 text-[10px] font-semibold transition ${
                  status.myasus.tru2lifeEnabled
                    ? "border-indigo-400 bg-indigo-600 text-white"
                    : "border-slate-300 bg-white text-slate-700"
                }`}
              >
                Tru2Life: {status.myasus.tru2lifeEnabled ? "ON" : "OFF"}
              </button>
              <button
                type="button"
                disabled={bridgeBusy}
                onClick={() =>
                  void applyMyAsus({
                    targetModeEnabled: !status.myasus!.targetModeEnabled,
                  })
                }
                className={`rounded-lg border px-2 py-1.5 text-[10px] font-semibold transition ${
                  status.myasus.targetModeEnabled
                    ? "border-violet-400 bg-violet-600 text-white"
                    : "border-slate-300 bg-white text-slate-700"
                }`}
              >
                Target Mode: {status.myasus.targetModeEnabled ? "ON" : "OFF"}
              </button>
            </div>

            {/* OLED Care */}
            <div className="rounded-lg bg-white/90 p-2">
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-semibold text-slate-700">
                  ASUS OLED Care
                </span>
                <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[8px] font-semibold text-emerald-700">
                  Pixel Shift: Permanen ON
                </span>
              </div>
              <div className="mt-1.5 grid grid-cols-3 gap-1">
                <button
                  type="button"
                  disabled={bridgeBusy}
                  onClick={() =>
                    void applyMyAsus({
                      oledPixelRefresh: !status.myasus!.oledPixelRefresh,
                    })
                  }
                  className={`rounded-md px-1.5 py-1 text-[9px] font-semibold ${
                    status.myasus.oledPixelRefresh
                      ? "bg-sky-600 text-white"
                      : "border border-slate-200 bg-slate-50 text-slate-600"
                  }`}
                >
                  Pixel Refresh
                </button>
                <button
                  type="button"
                  disabled={bridgeBusy}
                  onClick={() =>
                    void applyMyAsus({
                      oledTaskbarAutohide: !status.myasus!.oledTaskbarAutohide,
                    })
                  }
                  className={`rounded-md px-1.5 py-1 text-[9px] font-semibold ${
                    status.myasus.oledTaskbarAutohide
                      ? "bg-sky-600 text-white"
                      : "border border-slate-200 bg-slate-50 text-slate-600"
                  }`}
                >
                  Auto-Hide Bar
                </button>
                <button
                  type="button"
                  disabled={bridgeBusy}
                  onClick={() =>
                    void applyMyAsus({
                      oledTaskbarTransparency:
                        !status.myasus!.oledTaskbarTransparency,
                    })
                  }
                  className={`rounded-md px-1.5 py-1 text-[9px] font-semibold ${
                    status.myasus.oledTaskbarTransparency
                      ? "bg-sky-600 text-white"
                      : "border border-slate-200 bg-slate-50 text-slate-600"
                  }`}
                >
                  Transparan
                </button>
              </div>
              <div className="mt-2 space-y-1.5 border-t border-slate-100 pt-1.5">
                <div className="flex items-center gap-2">
                  <span className="text-[9.5px] font-medium text-slate-600">
                    Dimming:
                  </span>
                  <input
                    type="range"
                    min={10}
                    max={100}
                    step={5}
                    value={dimmingSlider}
                    disabled={bridgeBusy}
                    onChange={(e) => setDimmingSlider(Number(e.target.value))}
                    onMouseUp={() =>
                      void applyMyAsus({ oledFlickerFreeDimming: dimmingSlider })
                    }
                    onTouchEnd={() =>
                      void applyMyAsus({ oledFlickerFreeDimming: dimmingSlider })
                    }
                    className="h-1.5 flex-1 cursor-pointer accent-sky-600"
                  />
                  <span className="w-8 text-right text-[9.5px] font-bold text-slate-700">
                    {dimmingSlider}%
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  <label className="text-[9px] font-medium text-slate-500">
                    Visual Mode
                    <select
                      value={status.myasus.visualMode || "default"}
                      disabled={bridgeBusy}
                      onChange={(e) =>
                        void applyMyAsus({ visualMode: e.target.value })
                      }
                      className="mt-0.5 w-full rounded border border-slate-200 bg-slate-50 px-1.5 py-1 text-[9.5px] font-semibold text-slate-700"
                    >
                      <option value="default">Default</option>
                      <option value="vivid">Vivid</option>
                      <option value="manual">Manual</option>
                      <option value="eyecare">Eyecare</option>
                      <option value="ereading">E-Reading</option>
                    </select>
                  </label>
                  <label className="text-[9px] font-medium text-slate-500">
                    Color Gamut
                    <select
                      value={status.myasus.colorGamut || "native"}
                      disabled={bridgeBusy}
                      onChange={(e) =>
                        void applyMyAsus({ colorGamut: e.target.value })
                      }
                      className="mt-0.5 w-full rounded border border-slate-200 bg-slate-50 px-1.5 py-1 text-[9.5px] font-semibold text-slate-700"
                    >
                      <option value="native">Native</option>
                      <option value="srgb">sRGB</option>
                      <option value="dcip3">DCI-P3</option>
                      <option value="displayp3">Display P3</option>
                    </select>
                  </label>
                </div>
              </div>
            </div>

            {/* Keyboard Backlight Sleep Mode */}
            <div className="rounded-lg bg-white/90 p-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10px] font-semibold text-slate-700">
                  Keyboard Backlight Sleep
                </span>
                <select
                  value={status.myasus.kbdBacklightTimeoutMinutes}
                  disabled={
                    bridgeBusy ||
                    status.myasus.kbdBacklightSleepMode === "never"
                  }
                  onChange={(e) =>
                    void applyMyAsus({
                      kbdBacklightTimeoutMinutes: Number(e.target.value),
                    })
                  }
                  className="rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-[9px] text-slate-700"
                >
                  {[1, 3, 5, 10, 15, 30].map((m) => (
                    <option key={m} value={m}>
                      {m} menit
                    </option>
                  ))}
                </select>
              </div>
              <div className="mt-1.5 grid grid-cols-3 gap-1">
                {[
                  { id: "never", label: "Selalu Nyala" },
                  { id: "ac_and_battery", label: "AC + Baterai" },
                  { id: "battery_only", label: "Baterai Saja" },
                ].map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    disabled={bridgeBusy}
                    onClick={() =>
                      void applyMyAsus({ kbdBacklightSleepMode: opt.id })
                    }
                    className={`rounded-md px-1.5 py-1 text-[9px] font-semibold ${
                      status.myasus!.kbdBacklightSleepMode === opt.id
                        ? "bg-slate-900 text-white"
                        : "border border-slate-200 bg-slate-50 text-slate-600"
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            {/* AI Studio Camera Effects + Audio Mute & MyASUS Noise-Canceling */}
            <div className="rounded-lg bg-white/90 p-2">
              <span className="block text-[10px] font-semibold text-slate-700">
                AI Studio Camera Efek (Sinkron Config)
              </span>
              <div className="mt-1 grid grid-cols-4 gap-1">
                {[
                  { id: "off", label: "Off" },
                  { id: "lighting", label: "Lighting" },
                  { id: "blur", label: "Blur" },
                  { id: "motion_tracking", label: "Tracking" },
                ].map((cam) => (
                  <button
                    key={cam.id}
                    type="button"
                    disabled={bridgeBusy}
                    onClick={() => void applyMyAsus({ aiCameraMode: cam.id })}
                    className={`rounded-md px-1 py-1 text-[9px] font-semibold ${
                      status.myasus!.aiCameraMode === cam.id
                        ? "bg-violet-600 text-white"
                        : "border border-slate-200 bg-slate-50 text-slate-600"
                    }`}
                  >
                    {cam.label}
                  </button>
                ))}
              </div>

              <div className="mt-2 border-t border-slate-100 pt-1.5">
                <span className="block text-[10px] font-semibold text-slate-700">
                  Audio &amp; AI Noise-Canceling (Sinkron 2 Arah)
                </span>
                <div className="mt-1 grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    disabled={bridgeBusy}
                    onClick={() =>
                      void applyMyAsus({ micMuted: !status.myasus!.micMuted })
                    }
                    className={`rounded-md border px-2 py-1 text-[9.5px] font-semibold transition ${
                      status.myasus.micMuted
                        ? "border-red-300 bg-red-50 text-red-700"
                        : "border-emerald-300 bg-emerald-50 text-emerald-800"
                    }`}
                  >
                    Mic: {status.myasus.micMuted ? "Muted" : "Aktif"}
                  </button>
                  <button
                    type="button"
                    disabled={bridgeBusy}
                    onClick={() =>
                      void applyMyAsus({
                        speakerMuted: !status.myasus!.speakerMuted,
                      })
                    }
                    className={`rounded-md border px-2 py-1 text-[9.5px] font-semibold transition ${
                      status.myasus.speakerMuted
                        ? "border-red-300 bg-red-50 text-red-700"
                        : "border-emerald-300 bg-emerald-50 text-emerald-800"
                    }`}
                  >
                    Speaker: {status.myasus.speakerMuted ? "Muted" : "Aktif"}
                  </button>
                </div>
                <p className="mt-1.5 text-[9px] text-slate-500">
                  MyASUS Realtek APO · AI Mic:{" "}
                  <strong>{status.myasus.aiNoiseCancelingMic}</strong> · AI
                  Speaker:{" "}
                  <strong>
                    {status.myasus.aiNoiseCancelingSpeaker ? "ON" : "OFF"}
                  </strong>
                </p>
              </div>
            </div>
          </div>
        )}

        {bridgeFeedback && (
          <p className="mt-1.5 text-[10px] leading-snug text-sky-800">
            {bridgeFeedback}
          </p>
        )}
      </div>

      {/* Custom Apps & System Tools (Sinkron dengan G-Helper Omni + AI MCP Operator) */}
      <div className="mt-3 rounded-xl border border-slate-200 bg-white p-3">
        <div className="flex items-center justify-between gap-2">
          <div>
            <p className="text-xs font-semibold text-slate-800">
              Custom Apps &amp; System Tools (AI Operator)
            </p>
            <p className="text-[10px] text-slate-500">
              Concat &amp; FigCraft siap dioperasikan langsung via Chat Omni (MCP) · 0 MB RAM saat ditutup
            </p>
          </div>
        </div>
        <div className="mt-2 grid grid-cols-3 gap-1.5">
          {[
            { id: "concat", label: "Concat (MCP)", cls: "border-rose-200 bg-rose-50 text-rose-700 hover:bg-rose-100" },
            { id: "figcraft", label: "FigCraft (MCP)", cls: "border-violet-200 bg-violet-50 text-violet-700 hover:bg-violet-100" },
            { id: "live_wallpaper", label: "Live Wallpaper", cls: "border-indigo-200 bg-indigo-50 text-indigo-700 hover:bg-indigo-100" },
            { id: "yogurt", label: "Yogurt", cls: "border-pink-200 bg-pink-50 text-pink-700 hover:bg-pink-100" },
            { id: "system_informer", label: "Sys Informer", cls: "border-sky-200 bg-sky-50 text-sky-700 hover:bg-sky-100" },
            { id: "crystaldiskinfo", label: "CrystalDisk", cls: "border-cyan-200 bg-cyan-50 text-cyan-800 hover:bg-cyan-100" },
            { id: "bottom", label: "bottom (btm)", cls: "border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100" },
            { id: "yazi", label: "Yazi (Files)", cls: "border-yellow-300 bg-yellow-50 text-yellow-800 hover:bg-yellow-100" },
            { id: "rclone", label: "rclone CLI", cls: "border-amber-200 bg-amber-50 text-amber-800 hover:bg-amber-100" },
          ].map((tool) => (
            <button
              key={tool.id}
              type="button"
              disabled={isBusy || bridgeBusy}
              onClick={async () => {
                if (!window.assistant?.openCustomTool) return;
                setBridgeBusy(true);
                try {
                  setBridgeFeedback(await window.assistant.openCustomTool(tool.id));
                } catch (err) {
                  setBridgeFeedback(
                    err instanceof Error ? err.message : `Gagal membuka ${tool.label}.`,
                  );
                } finally {
                  setBridgeBusy(false);
                }
              }}
              className={`rounded-lg border px-2 py-1.5 text-[10px] font-semibold transition disabled:opacity-50 ${tool.cls}`}
            >
              {tool.label}
            </button>
          ))}
          <button
            type="button"
            disabled={isBusy || bridgeBusy}
            onClick={() => void window.assistant?.openTaskManager().then(setBridgeFeedback)}
            className="col-span-3 rounded-lg border border-slate-200 bg-slate-50 px-2 py-1.5 text-[10px] font-semibold text-slate-700 transition hover:bg-slate-100 disabled:opacity-50"
          >
            Windows Task Manager
          </button>
        </div>
      </div>

      <div className="mt-3 rounded-xl border border-slate-200 bg-white p-3">
        <p className="text-[11px] font-semibold text-slate-700">
          Pemakai RAM terbesar
        </p>
        <div className="mt-1 space-y-1">
          {status?.topMemoryProcesses.map((process, index) => (
            <div
              key={`${process.name}-${index}`}
              className="flex justify-between text-[10px] text-slate-500"
            >
              <span className="truncate">{process.name}</span>
              <span>{process.memoryMb} MB</span>
            </div>
          ))}
        </div>
        <p className="mt-2 text-[10px] leading-relaxed text-slate-400">
          Omni tidak menutup aplikasi. Pembersihan hanya memangkas working set
          proses background besar dan dapat membuat aplikasi sedikit lambat
          saat datanya dimuat kembali.
        </p>
      </div>

      {(error || status?.lastError) && (
        <p className="mt-2 rounded-lg bg-red-50 p-2 text-[10px] text-red-600">
          {error || status?.lastError}
        </p>
      )}
      <p className="mt-2 text-[10px] text-slate-500">
        {status?.lastAction}
      </p>
      <button
        type="button"
        disabled={isBusy}
        onClick={onOpenMyAsus}
        className="mt-2 w-full rounded-lg border border-slate-300 bg-white py-2 text-xs font-semibold text-slate-700"
      >
        Buka MyASUS
      </button>
    </section>
  );
}

function StatusCard({
  label,
  value,
  warning,
  detail,
}: {
  label: string;
  value: string;
  warning: boolean;
  detail?: string;
}) {
  return (
    <div
      className={`rounded-xl border p-3 ${
        warning
          ? "border-amber-300 bg-amber-50"
          : "border-slate-200 bg-white"
      }`}
    >
      <p className="text-[10px] text-slate-500">{label}</p>
      <p className="mt-1 text-xs font-semibold text-slate-800">{value}</p>
      {detail && (
        <p className="mt-1 text-[9px] leading-tight text-slate-400">
          {detail}
        </p>
      )}
    </div>
  );
}

function formatPercent(value: number | null | undefined) {
  return value === null || value === undefined
    ? "Tidak tersedia"
    : `${value.toFixed(0)}%`;
}

function formatGpuDetail(status: SystemStatus | null) {
  if (!status) return undefined;

  const load =
    status.gpuLoadPercent === null
      ? "Load tidak tersedia"
      : `Load ${status.gpuLoadPercent.toFixed(0)}%`;
  const memory =
    status.gpuSharedMemoryUsedMb === null ||
    status.gpuSharedMemoryTotalMb === null
      ? null
      : `Shared ${formatMemory(status.gpuSharedMemoryUsedMb)} / ${formatMemory(status.gpuSharedMemoryTotalMb)}`;
  const temperature =
    status.gpuTemperatureCelsius === null
      ? "Suhu tidak diekspos GPU"
      : `${status.gpuTemperatureCelsius.toFixed(1)} C`;

  return [load, memory, temperature].filter(Boolean).join(" · ");
}

function formatMemory(valueMb: number) {
  return valueMb >= 1024
    ? `${(valueMb / 1024).toFixed(1)} GB`
    : `${valueMb.toFixed(0)} MB`;
}

function formatSamsungMode(mode: SamsungMode | undefined) {
  if (mode === "performance") return "Performance";
  if (mode === "balanced") return "Balanced";
  if (mode === "power-saving") return "Power Saving";
  if (mode === "custom") return "Custom";
  return "Tidak diketahui";
}

function formatStorageThroughput(status: SystemStatus | null) {
  if (!status) return undefined;

  const read = formatRate(
    status.samsungMagician.readBytesPerSecond,
  );
  const write = formatRate(
    status.samsungMagician.writeBytesPerSecond,
  );
  return `Read ${read} / Write ${write}`;
}

function formatRate(value: number | null) {
  if (value === null) return "-";
  if (value >= 1024 * 1024) {
    return `${(value / 1024 / 1024).toFixed(1)} MB/s`;
  }
  return `${(value / 1024).toFixed(0)} KB/s`;
}

function NumberField({
  label,
  value,
  suffix,
  onChange,
}: {
  label: string;
  value: number;
  suffix: string;
  onChange: (value: string) => void;
}) {
  return (
    <label className="text-[10px] text-slate-500">
      {label}
      <span className="mt-1 flex rounded-lg border border-slate-200 bg-white">
        <input
          type="number"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          className="min-w-0 flex-1 bg-transparent px-2 py-1.5 text-xs text-slate-800 outline-none"
        />
        <span className="px-1.5 py-1.5 text-[10px] text-slate-400">
          {suffix}
        </span>
      </span>
    </label>
  );
}

function ControlGroup({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="mt-3">
      <p className="mb-1 text-[11px] font-semibold text-slate-700">
        {label}
      </p>
      <div className="flex gap-2">{children}</div>
    </div>
  );
}

function ControlButton({
  active,
  disabled,
  onClick,
  children,
}: {
  active: boolean;
  disabled: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className={`flex-1 rounded-lg border px-2 py-2 text-[10px] font-semibold ${
        active
          ? "border-indigo-500 bg-indigo-50 text-indigo-700"
          : "border-slate-200 bg-white text-slate-600"
      } disabled:opacity-50`}
    >
      {children}
    </button>
  );
}

function formatBatteryModeLabel(mode?: BatteryMode) {
  if (mode === "balanced") return "Balanced (80%)";
  if (mode === "lifespan") return "Lifespan (60%)";
  if (mode === "full") return "Full Capacity (100%)";
  return "-";
}

function formatWorkloadState(state?: SystemStatus["workloadState"]) {
  if (state === "gaming") return "Gaming";
  if (state === "heavy") return "Kerja Berat";
  if (state === "normal") return "Normal";
  if (state === "idle") return "Santai";
  return "Mendeteksi...";
}

function formatTaskStatus(task: ScheduledTask) {
  if (task.status === "watching") return "Memantau kondisi";
  if (task.status === "waiting_delay") {
    if (!task.executeAt) return "Menunggu jadwal";
    const diffMin = Math.ceil((Date.parse(task.executeAt) - Date.now()) / 60_000);
    if (diffMin <= 0) return "Mengeksekusi sebentar lagi";
    if (diffMin < 60) return `Countdown: ${diffMin} menit lagi`;
    const hrs = Math.floor(diffMin / 60);
    const mins = diffMin % 60;
    return mins > 0
      ? `Countdown: ${hrs} jam ${mins} menit lagi`
      : `Countdown: ${hrs} jam lagi`;
  }
  if (task.status === "completed") return "Selesai";
  if (task.status === "failed") return "Gagal";
  return "Pause";
}
