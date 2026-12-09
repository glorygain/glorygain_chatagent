/**
 * Cuts a reply that arrives word by word into sentences that can be spoken while the rest is still being written, the way a
 * voice assistant starts talking before it has finished thinking. Pure, so it is tested on its own.
 *
 * A chunk ends at a sentence end (. ! ? or a line break). The very first chunk may also end early at a comma or similar once it is
 * long enough, so the first sound starts sooner. Chunks are never tiny: a short fragment is held and joined to the next one.
 */
const END = /[.!?]["')\]]*(?=\s)|\n/
const CLAUSE = /[,;:](?=\s)|\s[-–—](?=\s)/

export class SentenceSplitter {
  private buffer = ''
  private emitted = 0
  constructor(private readonly firstClauseMin = 45, private readonly minChars = 12) {}

  /** Adds text and returns the chunks that are now complete. */
  push(delta: string): string[] {
    this.buffer += delta
    const out: string[] = []
    let from = 0
    for (;;) {
      const cut = this.findCut(from)
      if (cut === -1) break
      const chunk = this.buffer.slice(0, cut).replace(/\s+/g, ' ').trim()
      if (chunk.length < this.minChars) { from = cut; continue } // too short to speak alone: it is joined to what follows
      out.push(chunk)
      this.emitted++
      this.buffer = this.buffer.slice(cut)
      from = 0
    }
    return out
  }

  /** The text still waiting when the reply is over. */
  flush(): string[] {
    const rest = this.buffer.replace(/\s+/g, ' ').trim()
    this.buffer = ''
    if (!rest) return []
    this.emitted++
    return [rest]
  }

  private findCut(from: number): number {
    const tail = this.buffer.slice(from)
    const end = END.exec(tail)
    if (end) return from + end.index + end[0].length
    if (this.emitted === 0 && this.buffer.length >= this.firstClauseMin) {
      // The first chunk may end at a clause break past the minimum length.
      const start = Math.max(from, this.firstClauseMin)
      const clause = CLAUSE.exec(this.buffer.slice(start))
      if (clause) return start + clause.index + clause[0].length
    }
    return -1
  }
}
