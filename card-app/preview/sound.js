const profiles = {
  snow: { ambient: 320, bed: .095, pulse: .028, rate: .14, scratch: 940 },
  sand: { ambient: 1060, bed: .105, pulse: .080, rate: .119, scratch: 1670 },
  rain: { ambient: 2540, bed: .073, pulse: .009, rate: .27, scratch: 0 },
}

export function createWritingSound() {
  const Audio = window.AudioContext || window.webkitAudioContext
  if (!Audio) return null
  const ctx = new Audio()
  const master = ctx.createGain()
  master.gain.value = 0
  master.connect(ctx.destination)

  function loop(seconds, fill) {
    const buffer = ctx.createBuffer(1,ctx.sampleRate*seconds,ctx.sampleRate)
    fill(buffer.getChannelData(0),ctx.sampleRate)
    const source = ctx.createBufferSource()
    source.buffer = buffer
    source.loop = true
    source.start()
    return source
  }

  function noise(seconds, soften) {
    return loop(seconds,samples => {
      let previous = 0
      for (let i=0;i<samples.length;i++) {
        previous = previous*soften+(Math.random()*2-1)*(1-soften)
        samples[i] = previous
      }
    })
  }

  const bed = ctx.createGain()
  const air = ctx.createBiquadFilter()
  air.type = 'lowpass'
  noise(12,.65).connect(air).connect(bed).connect(master)
  const pulse = ctx.createOscillator()
  const pulseAmount = ctx.createGain()
  pulse.type = 'sine'
  pulse.connect(pulseAmount).connect(bed.gain)
  pulse.start()

  const rain = ctx.createGain()
  rain.gain.value = 0
  loop(12,(samples,rate) => {
    for (let drop=0;drop<360;drop++) {
      const start = Math.floor(Math.random()*samples.length)
      const length = Math.floor(rate*(.005+Math.random()*.018))
      const tone = 1050+Math.random()*1360
      for (let i=0;i<length;i++) {
        samples[(start+i)%samples.length] += Math.sin(i*tone*2*Math.PI/rate)
          *Math.exp(-i/(length*.18))*(1-Math.exp(-i/18))*.18
      }
    }
  }).connect(rain).connect(master)

  const gull = ctx.createGain()
  gull.gain.value = 0
  const distance = ctx.createBiquadFilter()
  distance.type = 'lowpass'
  distance.frequency.value = 1210
  loop(31,(samples,rate) => {
    for (const [start,duration,pitch,level] of [[6.2,.73,650,.13],[7.16,.53,595,.075],[23.8,.88,620,.09]]) {
      let phase = 0
      for (let i=0;i<duration*rate;i++) {
        const t = i/(duration*rate)
        phase += (pitch+310*Math.sin(Math.PI*t)-125*t+18*Math.sin(t*29))*Math.PI*2/rate
        const envelope = Math.sin(Math.PI*t)**2
        samples[Math.round(start*rate)+i] += envelope*level*(Math.sin(phase)+.27*Math.sin(phase*2))
      }
    }
  }).connect(distance).connect(gull).connect(master)

  const scrape = ctx.createGain()
  scrape.gain.value = 0
  const texture = ctx.createBiquadFilter()
  texture.type = 'bandpass'
  texture.Q.value = .78
  noise(3,.27).connect(texture).connect(scrape).connect(master)

  const glass = ctx.createGain()
  glass.gain.value = 0
  const primary = ctx.createOscillator()
  const harmonic = ctx.createOscillator()
  const sheen = ctx.createGain()
  sheen.gain.value = .12
  primary.type = 'sine'
  harmonic.type = 'sine'
  primary.connect(glass).connect(master)
  harmonic.connect(sheen).connect(glass)
  primary.start()
  harmonic.start()

  let selected = 'snow'
  function smooth(parameter,value,time = .10) {
    parameter.setTargetAtTime(value,ctx.currentTime,time)
  }

  return {
    scene(id) {
      selected = id
      const profile = profiles[id]
      smooth(air.frequency,profile.ambient,.28)
      smooth(bed.gain,profile.bed,.28)
      smooth(pulseAmount.gain,profile.pulse,.28)
      smooth(pulse.frequency,profile.rate,.28)
      smooth(rain.gain,id === 'rain' ? .21 : 0,.28)
      smooth(gull.gain,id === 'sand' ? .19 : 0,.36)
      smooth(scrape.gain,0,.035)
      smooth(glass.gain,0,.035)
    },
    async enable(active) {
      if (active) await ctx.resume()
      smooth(master.gain,active ? .58 : 0,.14)
    },
    rub(speed) {
      if (selected === 'rain') {
        const resonance = 385+145*Math.min(speed,1)
        smooth(primary.frequency,resonance,.042)
        smooth(harmonic.frequency,resonance*2.06,.049)
        smooth(glass.gain,Math.min(.037,.006+speed*.037),.044)
        return
      }
      const {scratch} = profiles[selected]
      smooth(scrape.gain,Math.min(.10,.014+speed*.105),.038)
      smooth(texture.frequency,scratch*(.9+Math.min(.35,speed)),.05)
    },
    stop() {
      smooth(scrape.gain,0,.045)
      smooth(glass.gain,0,.067)
    },
    dispose() { void ctx.close() },
  }
}
