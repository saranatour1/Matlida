/**
 * The call's microphone, posted in chunks of 1024 samples (about 21 ms) from
 * the audio thread with their loudness (RMS). Animation frames stop in a
 * background tab; this doesn't, so calls keep taking turns while you're on
 * another tab. The call keeps the samples of what you say and sends only that.
 */
const SIZE = 1024

class Mic extends AudioWorkletProcessor {
  chunk = new Float32Array(SIZE)
  at = 0

  process([input]) {
    const samples = input[0]
    if (!samples) return true
    for (const x of samples) {
      this.chunk[this.at++] = x
      if (this.at === SIZE) this.post()
    }
    return true
  }

  post() {
    let sum = 0
    for (const x of this.chunk) sum += x * x
    const level = Math.sqrt(sum / SIZE)
    this.port.postMessage({ level, samples: this.chunk }, [this.chunk.buffer])
    this.chunk = new Float32Array(SIZE)
    this.at = 0
  }
}

registerProcessor('mic', Mic)
