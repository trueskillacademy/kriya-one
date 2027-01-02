/**
 * The version of this computer's C library, e.g. "2.39"; undefined: another one (musl), or not Linux. Node says it in its
 * report. Asked without the connections: for each of them the report would ask the DNS for a name, and the whole server
 * stands still meanwhile (3 to 5 seconds were seen).
 */
export function glibcHere(): string | undefined {
  const report = process.report as NodeJS.ProcessReport & { excludeNetwork: boolean }; // not in Node's types yet
  const was = report.excludeNetwork;
  report.excludeNetwork = true;
  try {
    return (report.getReport() as { header?: { glibcVersionRuntime?: string } }).header?.glibcVersionRuntime;
  } finally {
    report.excludeNetwork = was;
  }
}
