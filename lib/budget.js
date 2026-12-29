import { readFileSync, renameSync, writeFileSync } from "node:fs";

export function utcDay(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

/** Rounded so the state file stays readable. */
function round(usd) {
  return Math.round(usd * 1e9) / 1e9;
}

/**
 * Global daily run cap and estimated-spend cap, resetting at the UTC day boundary.
 *
 * startRun(estimateUsd) books one run and reserves a worst-case cost for the whole run
 * before any model is called, so concurrent runs cannot overshoot together. Each call
 * commits its own worst case on the run's ticket first (beginCall, which grows the
 * reservation within the cap if needed, e.g. for a retry) and swaps in the actual cost
 * afterwards (endCall). finishRun() replaces the reservation with what was charged. A
 * call whose real cost is unknown (timeout, abort, error, no usage) stays charged at
 * its full worst case.
 *
 * With a stateFile, {date, runs, spendUsd} is persisted atomically (write + rename)
 * after every change, so a restart does not reset the day. spendUsd includes the
 * reservations of runs still in flight, so a crash mid-run leaves the day charged
 * conservatively.
 */
export class DailyBudget {
  constructor({ maxRuns, maxSpendUsd, stateFile = null, now = Date.now, onError = () => {} }) {
    this.maxRuns = maxRuns;
    this.maxSpendUsd = maxSpendUsd;
    this.stateFile = stateFile;
    this.now = now;
    this.onError = onError;
    this.state = { date: utcDay(now()), runs: 0, spendUsd: 0 };
    if (stateFile) this.#load();
  }

  #load() {
    try {
      const raw = JSON.parse(readFileSync(this.stateFile, "utf8"));
      if (
        raw &&
        typeof raw.date === "string" &&
        Number.isFinite(raw.runs) &&
        Number.isFinite(raw.spendUsd) &&
        raw.runs >= 0 &&
        raw.spendUsd >= 0
      ) {
        this.state = { date: raw.date, runs: raw.runs, spendUsd: raw.spendUsd };
      } else {
        // Unreadable counters: assume the day is used up rather than starting at zero.
        this.state = { date: utcDay(this.now()), runs: this.maxRuns, spendUsd: this.maxSpendUsd };
        this.onError(Object.assign(new Error("invalid state file"), { code: "EBADSTATE" }));
      }
    } catch (err) {
      if (err.code !== "ENOENT") {
        this.state = { date: utcDay(this.now()), runs: this.maxRuns, spendUsd: this.maxSpendUsd };
        this.onError(err);
      }
    }
    this.#roll();
  }

  #roll() {
    const today = utcDay(this.now());
    if (this.state.date !== today) this.state = { date: today, runs: 0, spendUsd: 0 };
  }

  #save() {
    if (!this.stateFile) return;
    const tmp = `${this.stateFile}.tmp`;
    try {
      const data = { date: this.state.date, runs: this.state.runs, spendUsd: round(this.state.spendUsd) };
      writeFileSync(tmp, `${JSON.stringify(data)}\n`, { mode: 0o600 });
      renameSync(tmp, this.stateFile);
    } catch (err) {
      this.onError(err);
    }
  }

  /**
   * Returns a ticket, or { error: "runs" | "spend" } if the day's run cap or spend cap
   * would be exceeded.
   */
  startRun(estimateUsd) {
    this.#roll();
    if (this.state.runs + 1 > this.maxRuns) return { error: "runs" };
    if (this.state.spendUsd + estimateUsd > this.maxSpendUsd) return { error: "spend" };
    this.state.runs += 1;
    this.state.spendUsd += estimateUsd;
    this.#save();
    return { date: this.state.date, reservedUsd: estimateUsd, chargedUsd: 0, finished: false };
  }

  /**
   * Before a call: commit its worst case against the run's reservation, growing the
   * reservation (within the daily cap) if needed, e.g. for a retry. False = no budget.
   */
  beginCall(ticket, worstUsd) {
    if (!ticket || ticket.finished) return false;
    const needed = ticket.chargedUsd + worstUsd - ticket.reservedUsd;
    if (needed > 0) {
      this.#roll();
      if (ticket.date !== this.state.date) return false;
      if (this.state.spendUsd + needed > this.maxSpendUsd) return false;
      this.state.spendUsd += needed;
      ticket.reservedUsd += needed;
      this.#save();
    }
    ticket.chargedUsd += worstUsd;
    return true;
  }

  /**
   * After a call: replace its worst case with the actual cost when known. actualUsd
   * null/undefined (timeout, abort, error, no usage) keeps the worst case.
   */
  endCall(ticket, worstUsd, actualUsd) {
    if (!ticket || ticket.finished) return;
    if (actualUsd == null || !Number.isFinite(actualUsd) || actualUsd < 0) return;
    ticket.chargedUsd = Math.max(0, ticket.chargedUsd - worstUsd + actualUsd);
  }

  /**
   * Replace the run's reservation with what it was charged. Calls are only made after
   * a successful reservation, so normally charged <= reserved; if a provider bills
   * more than our worst case, the larger figure is kept.
   */
  finishRun(ticket) {
    if (!ticket || ticket.finished) return;
    ticket.finished = true;
    this.#roll();
    if (ticket.date !== this.state.date) return; // that day's ledger is closed
    this.state.spendUsd = Math.max(0, this.state.spendUsd - ticket.reservedUsd + ticket.chargedUsd);
    this.#save();
  }

  snapshot() {
    this.#roll();
    return { ...this.state, spendUsd: round(this.state.spendUsd) };
  }
}
