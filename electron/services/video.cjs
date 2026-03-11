const path = require('path')
const os = require('os')
const fs = require('fs/promises')
const fsSync = require('fs')
const ffmpeg = require('fluent-ffmpeg')
const ffmpegPath = require('ffmpeg-static')
const ffprobePath = require('ffprobe-static')
const axios = require('axios')
const OpenAI = require('openai')
const { execFile } = require('child_process')
const GoogleTTS = require('gtts')

ffmpeg.setFfmpegPath(ffmpegPath)
ffmpeg.setFfprobePath(ffprobePath.path)

function toTimecode(totalSeconds) {
  const seconds = Math.max(0, totalSeconds)
  const hour = Math.floor(seconds / 3600)
  const min = Math.floor((seconds % 3600) / 60)
  const sec = Math.floor(seconds % 60)
  const ms = Math.floor((seconds - Math.floor(seconds)) * 1000)
  return `${String(hour).padStart(2, '0')}:${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')},${String(ms).padStart(3, '0')}`
}

function getSubtitleLines(script) {
  const compact = (script || '').replace(/\r/g, '\n')
  const rawLines = compact
    .split(/\n+/)
    .map((line) => line.trim())
    .filter(Boolean)
    .filter((line) => !/^(STYLE|HOOK|CONTENT|CTA)\s*:/i.test(line))

  if (rawLines.length > 0) {
    return rawLines
  }

  return compact
    .split(/[.!?]/)
    .map((line) => line.trim())
    .filter(Boolean)
}

function buildSrt(lines, audioDurationSec) {
  const safeLines = lines.length ? lines : ['Review san pham']
  const wordCounts = safeLines.map((line) => Math.max(1, line.split(/\s+/).length))
  const totalWords = wordCounts.reduce((sum, count) => sum + count, 0)

  let cursor = 0
  const blocks = safeLines.map((line, index) => {
    const ratio = wordCounts[index] / totalWords
    const duration = Math.max(1.2, audioDurationSec * ratio)
    const start = cursor
    const end = Math.min(audioDurationSec, cursor + duration)
    cursor = end

    return `${index + 1}\n${toTimecode(start)} --> ${toTimecode(end)}\n${line}\n`
  })

  return blocks.join('\n')
}

async function downloadImage(imageUrl, targetPath) {
  if (!imageUrl) {
    throw new Error('Khong co URL anh.')
  }

  if (String(imageUrl).startsWith('file://')) {
    const localPath = imageUrl.replace('file://', '')
    await fs.copyFile(localPath, targetPath)
    return
  }

  if (/^[a-zA-Z]:\\/.test(String(imageUrl))) {
    await fs.copyFile(imageUrl, targetPath)
    return
  }

  try {
    const origin = new URL(imageUrl).origin
    const response = await axios.get(imageUrl, {
      responseType: 'arraybuffer',
      timeout: 20000,
      headers: {
        Referer: origin,
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
      },
    })
    await fs.writeFile(targetPath, Buffer.from(response.data))
  } catch (_error) {
    const response = await axios.get(imageUrl, {
      responseType: 'arraybuffer',
      timeout: 20000,
    })
    await fs.writeFile(targetPath, Buffer.from(response.data))
  }
}

async function synthesizeSpeech(script, apiKey, voice, audioPath) {
  const client = new OpenAI({ apiKey })
  const speech = await client.audio.speech.create({
    model: 'gpt-4o-mini-tts',
    voice: voice || 'alloy',
    input: script,
    format: 'mp3',
  })
  const audioBuffer = Buffer.from(await speech.arrayBuffer())
  await fs.writeFile(audioPath, audioBuffer)
}

function parseVoiceSelection(voiceSelection) {
  const raw = String(voiceSelection || '').trim()
  if (!raw) {
    return {
      openaiVoice: 'alloy',
      edgeVoice: 'vi-VN-HoaiMyNeural',
      preference: 'edge',
    }
  }

  if (raw.startsWith('openai:')) {
    const v = raw.slice('openai:'.length) || 'alloy'
    return { openaiVoice: v, edgeVoice: mapToEdgeVoice(v), preference: 'openai' }
  }

  if (raw.startsWith('edge:')) {
    const v = raw.slice('edge:'.length) || 'vi-VN-HoaiMyNeural'
    return { openaiVoice: 'alloy', edgeVoice: v, preference: 'edge' }
  }

  return {
    openaiVoice: raw,
    edgeVoice: mapToEdgeVoice(raw),
    preference: 'openai',
  }
}

function mapToEdgeVoice(voice) {
  const normalized = String(voice || '').toLowerCase()
  const voiceMap = {
    alloy: 'vi-VN-HoaiMyNeural',
    ash: 'vi-VN-NamMinhNeural',
    coral: 'vi-VN-HoaiMyNeural',
    echo: 'vi-VN-NamMinhNeural',
    fable: 'en-US-JennyNeural',
    nova: 'en-US-AriaNeural',
    onyx: 'en-US-GuyNeural',
    shimmer: 'en-US-JennyNeural',
    verse: 'en-US-JennyNeural',
    sage: 'en-US-GuyNeural',
  }

  return voiceMap[normalized] || voice || 'vi-VN-HoaiMyNeural'
}

async function synthesizeSpeechWithEdge(script, edgeVoice, audioPath) {
  const edgeTtsModule = await import('edge-tts/out/index.js')
  const { tts } = edgeTtsModule
  const audioBuffer = await tts(script, { voice: edgeVoice })
  await fs.writeFile(audioPath, Buffer.from(audioBuffer))
}

function escapePowerShellLiteral(value) {
  return String(value || '').replace(/'/g, "''")
}

function runPowerShell(command) {
  return new Promise((resolve, reject) => {
    execFile(
      'powershell',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', command],
      { windowsHide: true, maxBuffer: 1024 * 1024 * 8 },
      (error, stdout, stderr) => {
        if (error) {
          reject(new Error(stderr || stdout || error.message))
          return
        }
        resolve()
      },
    )
  })
}

function runExecFile(command, args) {
  return new Promise((resolve, reject) => {
    execFile(
      command,
      args,
      { windowsHide: true, maxBuffer: 1024 * 1024 * 16 },
      (error, stdout, stderr) => {
        if (error) {
          reject(new Error(stderr || stdout || error.message))
          return
        }
        resolve({ stdout, stderr })
      },
    )
  })
}

async function resolvePythonCommand() {
  const candidates = [
    { cmd: 'py', args: ['-3', '--version'] },
    { cmd: 'python', args: ['--version'] },
  ]

  for (const candidate of candidates) {
    try {
      await runExecFile(candidate.cmd, candidate.args)
      return candidate.cmd
    } catch (_error) {
      continue
    }
  }
  return ''
}

async function ensureWritableDir(dirPath) {
  try {
    await fs.mkdir(dirPath, { recursive: true })
    await fs.access(dirPath)
    return true
  } catch (_error) {
    return false
  }
}

async function resolveOutputRootDir() {
  const driveDDir = path.join('D:\\', 'Review Product Generator')
  if (await ensureWritableDir(driveDDir)) {
    return driveDDir
  }

  const docsDir = path.join(os.homedir(), 'Documents', 'Review Product Generator')
  if (await ensureWritableDir(docsDir)) {
    return docsDir
  }

  const tmpDir = path.join(os.tmpdir(), 'review-product-generator')
  await ensureWritableDir(tmpDir)
  return tmpDir
}

async function synthesizeSpeechWithWindows(script, audioPath) {
  const safeText = escapePowerShellLiteral(script)
  const safePath = escapePowerShellLiteral(audioPath)
  const psCommand = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Speech
$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
$synth.Rate = 0
$synth.Volume = 100
# Uu tien giọng tiếng Việt nếu máy có cài.
$viVoice = $synth.GetInstalledVoices() | Where-Object { $_.VoiceInfo.Culture.Name -like 'vi-*' } | Select-Object -First 1
if ($viVoice) { $synth.SelectVoice($viVoice.VoiceInfo.Name) }
$synth.SetOutputToWaveFile('${safePath}')
$synth.Speak('${safeText}')
$synth.Dispose()
`
  await runPowerShell(psCommand)
}

async function synthesizeSpeechWithGoogle(script, audioPath, lang = 'vi') {
  await new Promise((resolve, reject) => {
    const tts = new GoogleTTS(script, lang)
    tts.save(audioPath, (error) => {
      if (error) {
        reject(error)
        return
      }
      resolve()
    })
  })
}

async function synthesizeSpeechWithXTTSLocal(script, speakerWavPath, outputWavPath, language = 'vi') {
  if (!speakerWavPath || !fsSync.existsSync(speakerWavPath)) {
    throw new Error('Ban can chon file giong mau hop le cho XTTS.')
  }

  const pythonCmd = await resolvePythonCommand()
  if (!pythonCmd) {
    throw new Error('Chua tim thay Python. Vui long cai Python 3.10+ truoc khi dung XTTS local.')
  }

  const scriptPath = path.join(__dirname, '..', 'scripts', 'xtts_synthesize.py')
  if (!fsSync.existsSync(scriptPath)) {
    throw new Error('Thieu file XTTS script trong app.')
  }

  const textPath = path.join(path.dirname(outputWavPath), 'xtts_text.txt')
  await fs.writeFile(textPath, script, 'utf-8')

  const args =
    pythonCmd === 'py'
      ? [
          '-3',
          scriptPath,
          '--text-file',
          textPath,
          '--speaker-wav',
          speakerWavPath,
          '--output-wav',
          outputWavPath,
          '--language',
          language,
        ]
      : [
          scriptPath,
          '--text-file',
          textPath,
          '--speaker-wav',
          speakerWavPath,
          '--output-wav',
          outputWavPath,
          '--language',
          language,
        ]

  try {
    await runExecFile(pythonCmd, args)
  } catch (error) {
    const hint =
      'XTTS local chua san sang. Cai dependencies: pip install TTS torch (lan dau se tai model).'
    throw new Error(`${hint}\n${error instanceof Error ? error.message : 'Unknown XTTS error'}`)
  }
}

async function synthesizeSpeechAuto(
  script,
  apiKey,
  voiceSelection,
  audioPathMp3,
  audioPathWav,
  voiceEngine = 'standard',
  voiceSamplePath = '',
) {
  if (voiceEngine === 'xtts-local') {
    await synthesizeSpeechWithXTTSLocal(script, voiceSamplePath, audioPathWav, 'vi')
    return { engine: 'xtts-local', voice: path.basename(voiceSamplePath || 'sample'), audioPath: audioPathWav }
  }

  const selected = parseVoiceSelection(voiceSelection)

  if (apiKey && selected.preference === 'openai') {
    try {
      await synthesizeSpeech(script, apiKey, selected.openaiVoice, audioPathMp3)
      return { engine: 'openai', voice: selected.openaiVoice, audioPath: audioPathMp3 }
    } catch (_error) {
      try {
        await synthesizeSpeechWithEdge(script, selected.edgeVoice, audioPathMp3)
        return { engine: 'edge-tts', voice: selected.edgeVoice, audioPath: audioPathMp3 }
      } catch (_edgeError) {
        try {
          await synthesizeSpeechWithGoogle(script, audioPathMp3, 'vi')
          return { engine: 'google-tts', voice: 'vi', audioPath: audioPathMp3 }
        } catch (_googleError) {
          await synthesizeSpeechWithWindows(script, audioPathWav)
          return { engine: 'windows-tts', voice: 'system-default', audioPath: audioPathWav }
        }
      }
    }
  }

  try {
    await synthesizeSpeechWithEdge(script, selected.edgeVoice, audioPathMp3)
    return { engine: 'edge-tts', voice: selected.edgeVoice, audioPath: audioPathMp3 }
  } catch (_edgeError) {
    if (apiKey) {
      try {
        await synthesizeSpeech(script, apiKey, selected.openaiVoice, audioPathMp3)
        return { engine: 'openai', voice: selected.openaiVoice, audioPath: audioPathMp3 }
      } catch (_openaiError) {
        try {
          await synthesizeSpeechWithGoogle(script, audioPathMp3, 'vi')
          return { engine: 'google-tts', voice: 'vi', audioPath: audioPathMp3 }
        } catch (_googleError) {
          await synthesizeSpeechWithWindows(script, audioPathWav)
          return { engine: 'windows-tts', voice: 'system-default', audioPath: audioPathWav }
        }
      }
    }
    try {
      await synthesizeSpeechWithGoogle(script, audioPathMp3, 'vi')
      return { engine: 'google-tts', voice: 'vi', audioPath: audioPathMp3 }
    } catch (_googleError) {
      await synthesizeSpeechWithWindows(script, audioPathWav)
      return { engine: 'windows-tts', voice: 'system-default', audioPath: audioPathWav }
    }
  }
}

function getAudioDuration(audioPath) {
  return new Promise((resolve, reject) => {
    ffmpeg.ffprobe(audioPath, (error, metadata) => {
      if (error) {
        reject(error)
        return
      }
      const duration = Number(metadata?.format?.duration || 0)
      resolve(duration > 0 ? duration : 15)
    })
  })
}

function getMediaDuration(mediaPath, fallback = 15) {
  return new Promise((resolve, reject) => {
    ffmpeg.ffprobe(mediaPath, (error, metadata) => {
      if (error) {
        reject(error)
        return
      }
      const duration = Number(metadata?.format?.duration || 0)
      resolve(duration > 0 ? duration : fallback)
    })
  })
}

function escapeSubtitlePath(filePath) {
  return filePath.replace(/\\/g, '/').replace(':', '\\:')
}

function runRender({ imagePath, audioPath, subtitlePath, outputPath, duration, burnSubtitle }) {
  return new Promise((resolve, reject) => {
    const command = ffmpeg()
      .input(imagePath)
      .inputOptions(['-loop 1'])
      .input(audioPath)
      .videoCodec('libx264')
      .audioCodec('aac')
      .outputOptions(['-pix_fmt yuv420p', '-shortest', '-movflags +faststart', '-preset veryfast'])
      .duration(duration)

    const filters = [
      'scale=1080:1920:force_original_aspect_ratio=increase',
      'crop=1080:1920',
    ]

    if (burnSubtitle) {
      const subtitleRef = escapeSubtitlePath(subtitlePath)
      filters.push(
        `subtitles='${subtitleRef}':force_style='FontName=Arial,FontSize=18,PrimaryColour=&Hffffff&,OutlineColour=&H000000&,BorderStyle=1,Outline=2,Shadow=1,Alignment=2,MarginV=58'`,
      )
    }

    command.videoFilters(filters).save(outputPath).on('end', resolve).on('error', reject)
  })
}

function runRenderFromSourceVideo({
  sourceVideoPath,
  audioPath,
  subtitlePath,
  outputPath,
  duration,
  startTime,
  burnSubtitle,
}) {
  return new Promise((resolve, reject) => {
    const command = ffmpeg()
      .input(sourceVideoPath)
      .inputOptions([`-ss ${Math.max(0, startTime).toFixed(2)}`])
      .duration(duration)
      .input(audioPath)
      .videoCodec('libx264')
      .audioCodec('aac')
      .outputOptions([
        '-map 0:v:0',
        '-map 1:a:0',
        '-pix_fmt yuv420p',
        '-shortest',
        '-movflags +faststart',
        '-preset veryfast',
      ])

    const filters = [
      'scale=1080:1920:force_original_aspect_ratio=increase',
      'crop=1080:1920',
    ]

    if (burnSubtitle) {
      const subtitleRef = escapeSubtitlePath(subtitlePath)
      filters.push(
        `subtitles='${subtitleRef}':force_style='FontName=Arial,FontSize=18,PrimaryColour=&Hffffff&,OutlineColour=&H000000&,BorderStyle=1,Outline=2,Shadow=1,Alignment=2,MarginV=58'`,
      )
    }

    command.videoFilters(filters).save(outputPath).on('end', resolve).on('error', reject)
  })
}

async function renderVideo(payload) {
  const {
    script,
    imageUrl,
    apiKey,
    voice = 'edge:vi-VN-HoaiMyNeural',
    voiceEngine = 'standard',
    voiceSamplePath = '',
  } = payload

  if (!script || !script.trim()) {
    throw new Error('Khong co script de render video.')
  }
  if (!imageUrl) {
    throw new Error('Khong tim thay anh san pham de render.')
  }

  const outputRootDir = await resolveOutputRootDir()
  const workingDir = path.join(outputRootDir, `video-${Date.now()}`)
  await fs.mkdir(workingDir, { recursive: true })

  const imagePath = path.join(workingDir, 'image.jpg')
  const audioPathMp3 = path.join(workingDir, 'voice.mp3')
  const audioPathWav = path.join(workingDir, 'voice.wav')
  const subtitlePath = path.join(workingDir, 'subtitle.srt')
  const outputPath = path.join(workingDir, 'review-video.mp4')

  await downloadImage(imageUrl, imagePath)
  const speechInfo = await synthesizeSpeechAuto(
    script,
    apiKey,
    voice,
    audioPathMp3,
    audioPathWav,
    voiceEngine,
    voiceSamplePath,
  )
  const audioPath = speechInfo.audioPath

  const duration = await getAudioDuration(audioPath)
  const subtitleLines = getSubtitleLines(script)
  const subtitleText = buildSrt(subtitleLines, duration)
  await fs.writeFile(subtitlePath, subtitleText, 'utf-8')

  try {
    await runRender({
      imagePath,
      audioPath,
      subtitlePath,
      outputPath,
      duration,
      burnSubtitle: true,
    })
  } catch (_error) {
    await runRender({
      imagePath,
      audioPath,
      subtitlePath,
      outputPath,
      duration,
      burnSubtitle: false,
    })
  }

  return {
    videoPath: outputPath,
    subtitlePath,
    audioPath,
    speechEngine: speechInfo.engine,
    speechVoice: speechInfo.voice,
  }
}

async function renderVideoVariantsFromSource(payload) {
  const {
    scripts = [],
    sourceVideoPath,
    sourceImagesPaths = [],
    apiKey,
    voice = 'edge:vi-VN-HoaiMyNeural',
    voiceEngine = 'standard',
    voiceSamplePath = '',
    platform = 'tiktok',
  } = payload

  const hasVideoSource = Boolean(sourceVideoPath)
  const hasImageSource = Array.isArray(sourceImagesPaths) && sourceImagesPaths.length > 0
  if (!hasVideoSource && !hasImageSource) {
    throw new Error('Ban can chon video hoac anh nguon.')
  }
  if (!Array.isArray(scripts) || scripts.length === 0) {
    throw new Error('Khong co script de tao video moi.')
  }

  const outputRootDir = await resolveOutputRootDir()
  const batchDir = path.join(outputRootDir, `remix-${Date.now()}`)
  await fs.mkdir(batchDir, { recursive: true })

  const sourceDuration = hasVideoSource ? await getMediaDuration(sourceVideoPath, 30) : 0
  const created = []

  for (let i = 0; i < scripts.length; i += 1) {
    const script = String(scripts[i] || '').trim()
    if (!script) continue

    const itemDir = path.join(batchDir, `${platform}-${String(i + 1).padStart(2, '0')}`)
    await fs.mkdir(itemDir, { recursive: true })

    const audioPathMp3 = path.join(itemDir, 'voice.mp3')
    const audioPathWav = path.join(itemDir, 'voice.wav')
    const subtitlePath = path.join(itemDir, 'subtitle.srt')
    const outputPath = path.join(itemDir, `video-${platform}-${String(i + 1).padStart(2, '0')}.mp4`)

    const speechInfo = await synthesizeSpeechAuto(
      script,
      apiKey,
      voice,
      audioPathMp3,
      audioPathWav,
      voiceEngine,
      voiceSamplePath,
    )
    const audioPath = speechInfo.audioPath
    const duration = await getAudioDuration(audioPath)
    const subtitleLines = getSubtitleLines(script)
    const subtitleText = buildSrt(subtitleLines, duration)
    await fs.writeFile(subtitlePath, subtitleText, 'utf-8')

    if (hasVideoSource) {
      const maxStart = Math.max(0, sourceDuration - duration - 0.2)
      const startTime = maxStart > 0 ? Math.min(maxStart, i * 2.3) : 0

      try {
        await runRenderFromSourceVideo({
          sourceVideoPath,
          audioPath,
          subtitlePath,
          outputPath,
          duration,
          startTime,
          burnSubtitle: true,
        })
      } catch (_error) {
        await runRenderFromSourceVideo({
          sourceVideoPath,
          audioPath,
          subtitlePath,
          outputPath,
          duration,
          startTime,
          burnSubtitle: false,
        })
      }
    } else {
      const selectedImage = sourceImagesPaths[i % sourceImagesPaths.length]
      try {
        await runRender({
          imagePath: selectedImage,
          audioPath,
          subtitlePath,
          outputPath,
          duration,
          burnSubtitle: true,
        })
      } catch (_error) {
        await runRender({
          imagePath: selectedImage,
          audioPath,
          subtitlePath,
          outputPath,
          duration,
          burnSubtitle: false,
        })
      }
    }

    created.push({
      outputPath,
      subtitlePath,
      audioPath,
      speechEngine: speechInfo.engine,
    })
  }

  return {
    outputDir: batchDir,
    videos: created,
  }
}

module.exports = {
  renderVideo,
  renderVideoVariantsFromSource,
}
