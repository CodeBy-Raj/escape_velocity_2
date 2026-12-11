const FRAME_SIZE = 4_096

class VinxaCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super()
    this.samples = new Float32Array(FRAME_SIZE)
    this.sampleCount = 0
  }

  process(inputs, outputs) {
    const channels = inputs[0]
    for (const output of outputs[0] ?? []) {
      output.fill(0)
    }

    if (!channels?.length) {
      return true
    }

    const frameCount = channels[0]?.length ?? 0
    const channelCount = channels.length

    for (let frame = 0; frame < frameCount; frame += 1) {
      let sample = 0
      if (channelCount === 1) {
        sample = channels[0][frame] ?? 0
      } else {
        for (let ch = 0; ch < channelCount; ch += 1) {
          sample += channels[ch][frame] ?? 0
        }
        sample /= channelCount
      }
      this.samples[this.sampleCount] = sample
      this.sampleCount += 1

      if (this.sampleCount === FRAME_SIZE) {
        const block = this.samples
        let energy = 0
        for (const value of block) {
          energy += value * value
        }
        this.port.postMessage({
          samples: block.buffer,
          rms: Math.sqrt(energy / block.length),
        }, [block.buffer])
        this.samples = new Float32Array(FRAME_SIZE)
        this.sampleCount = 0
      }
    }

    return true
  }
}

registerProcessor('vinxa-capture-processor', VinxaCaptureProcessor)
