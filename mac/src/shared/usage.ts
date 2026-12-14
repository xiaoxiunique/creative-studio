/// 拾帧自己占了多少 CPU 和内存（模式栏左下角）。主进程从 app.getAppMetrics() 拿每个进程的数，
/// 再用 webContents 的进程号认出它是哪个网页；这里只做合计和排序，纯函数，方便测试。

export interface ProcessMetric {
  pid: number;
  /** Electron 的进程类型：Browser / Tab / GPU / Utility … */
  type: string;
  /** 占一个核的百分比（和活动监视器一样，可以超过 100） */
  cpu: number;
  memoryKB: number;
}

export interface PageProcess {
  pid: number;
  url: string;
}

export interface AppUsageRow {
  label: string;
  cpu: number;
  memoryMB: number;
}

export interface AppUsage {
  cpu: number;
  memoryMB: number;
  processes: number;
  pages: number;
  /** 按内存从大到小 */
  top: AppUsageRow[];
}

const TYPE_LABEL: Record<string, string> = { Browser: "主进程", Tab: "网页", GPU: "GPU", Utility: "辅助进程" };

const round1 = (value: number) => Math.round(value * 10) / 10;

function siteOf(url: string): string {
  if (url.startsWith("file:") || url.startsWith("devtools:") || url.startsWith("http://localhost")) return "拾帧界面";
  try {
    return new URL(url).host || url;
  } catch {
    return url;
  }
}

export function summarizeUsage(metrics: ProcessMetric[], pages: PageProcess[]): AppUsage {
  const top = metrics.map((metric) => {
    const sites = [...new Set(pages.filter((page) => page.pid === metric.pid).map((page) => siteOf(page.url)))];
    const count = pages.filter((page) => page.pid === metric.pid).length;
    const label = sites.length === 0
      ? TYPE_LABEL[metric.type] ?? metric.type
      : sites.join("、") + (count > sites.length ? ` ×${count}` : "");
    return { label, cpu: round1(metric.cpu), memoryMB: round1(metric.memoryKB / 1024) };
  }).sort((a, b) => b.memoryMB - a.memoryMB);
  return {
    cpu: round1(metrics.reduce((sum, metric) => sum + metric.cpu, 0)),
    memoryMB: round1(metrics.reduce((sum, metric) => sum + metric.memoryKB, 0) / 1024),
    processes: metrics.length,
    pages: pages.length,
    top,
  };
}

export function formatMemory(mb: number): string {
  return mb < 1024 ? `${Math.round(mb)} MB` : `${(mb / 1024).toFixed(1)} GB`;
}
