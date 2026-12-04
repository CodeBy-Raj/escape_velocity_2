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
    let activeChannels = 0
    for (const channel of channels) {
      for (let i = 0; i < frameCount; i += 1) {
        if (channel[i] !== 0) {
          activeChannels += 1
          break
        }
      }
    }
    const divisor = activeChannels > 0 ? activeChannels : channels.length

    for (let frame = 0; frame < frameCount; frame += 1) {
      let sample = 0
      for (const channel of channels) {
        sample += channel[frame] ?? 0
      }
      this.samples[this.sampleCount] = sample / divisor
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
