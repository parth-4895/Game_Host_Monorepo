// Runs every detector and turns their individual findings into one verdict.
//
// Flag when any detector reports 'high', or when at least `mediumsToFlag`
// detectors independently report 'medium'. One weak signal on its own
// (a quick session, a big personal improvement) is normal for real players.
//
// Detector errors propagate on purpose: if the database is down we'd rather
// leave the message pending and retry than ack a submission nobody checked.

export class AnomalyPipeline {
  constructor({ detectors, mediumsToFlag = 2 }) {
    this.detectors = detectors;
    this.mediumsToFlag = mediumsToFlag;
  }

  /** → { flagged: boolean, reasons: string[], results: object[] } */
  async evaluate(submission) {
    const results = await Promise.all(this.detectors.map((d) => d.detect(submission)));

    const highs = results.filter((r) => r.severity === 'high');
    const mediums = results.filter((r) => r.severity === 'medium');
    const flagged = highs.length > 0 || mediums.length >= this.mediumsToFlag;

    const reasons = [...highs, ...mediums].map((r) => `${r.detector}: ${r.reason}`);
    return { flagged, reasons, results };
  }
}
