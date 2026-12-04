declare module 'sherpa-onnx-node' {
  export interface OnlineStream {
    acceptWaveform(waveform: { samples: Float32Array; sampleRate: number }): void
    inputFinished(): void
  }

  export interface OnlineRecognizerConfig {
    featConfig: { sampleRate: number; featureDim: number }
    modelConfig: {
      transducer: { encoder: string; decoder: string; joiner: string }
      tokens: string
      numThreads: number
      provider: 'cpu'
    }
    decodingMethod: 'greedy_search'
    enableEndpoint: boolean
  }

  export class OnlineRecognizer {
    constructor(config: OnlineRecognizerConfig)
    createStream(): OnlineStream
    isReady(stream: OnlineStream): boolean
    decode(stream: OnlineStream): void
    isEndpoint(stream: OnlineStream): boolean
    reset(stream: OnlineStream): void
    getResult(stream: OnlineStream): { text: string; is_final: boolean }
  }
}
