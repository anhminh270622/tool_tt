const fs = require('fs/promises')
const fsSync = require('fs')
const path = require('path')
const os = require('os')
const { spawn } = require('child_process')
const axios = require('axios')
const puppeteer = require('puppeteer')
const ffmpeg = require('fluent-ffmpeg')
const ffmpegPath = require('ffmpeg-static')
const ffprobePath = require('ffprobe-static')
const OpenAI = require('openai')

ffmpeg.setFfmpegPath(ffmpegPath)
ffmpeg.setFfprobePath(ffprobePath.path)

const VIDEO_EXTENSIONS = new Set(['.mp4', '.mov', '.mkv', '.webm', '.avi'])
const COMMON_MEDIA_EXTENSIONS = new Set([
  '.mp4',
  '.mov',
  '.mkv',
  '.webm',
  '.avi',
  '.m4a',
  '.mp3',
  '.aac',
  '.wav',
  '.ogg',
])
const downloadJobs = new Map()
const browserCookieSupport = {
  chrome: true,
  edge: true,
}

function getBundledYtDlpPath() {
  const exeName = process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp'
  return path.join(os.homedir(), '.creator-video-manager', 'bin', exeName)
}

async function resolveDefaultDownloadDir() {
  const primary = path.join('D:\\', 'Review Product Generator')
  try {
    await fs.mkdir(primary, { recursive: true })
    return primary
  } catch (_error) {
    const fallback = path.join(os.homedir(), 'Downloads', 'Creator Video Library Manager')
    await fs.mkdir(fallback, { recursive: true })
    return fallback
  }
}

async function ensureBundledYtDlp(onProgressLine = () => {}) {
  const binaryPath = getBundledYtDlpPath()
  if (fsSync.existsSync(binaryPath)) return binaryPath

  const downloadUrl =
    process.platform === 'win32'
      ? 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe'
      : 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp'
  const tempPath = `${binaryPath}.download`
  await fs.mkdir(path.dirname(binaryPath), { recursive: true })
  onProgressLine('Downloading yt-dlp binary (first run only)...')

  const response = await axios.get(downloadUrl, {
    responseType: 'stream',
    timeout: 180000,
    maxRedirects: 5,
  })
  await new Promise((resolve, reject) => {
    const writer = fsSync.createWriteStream(tempPath)
    response.data.pipe(writer)
    writer.on('finish', resolve)
    writer.on('error', reject)
  })
  await fs.rename(tempPath, binaryPath)
  if (process.platform !== 'win32') {
    await fs.chmod(binaryPath, 0o755).catch(() => undefined)
  }
  onProgressLine('yt-dlp binary ready.')
  return binaryPath
}

async function listVideos(inputDir) {
  const files = []

  async function walk(currentDir) {
    const entries = await fs.readdir(currentDir, { withFileTypes: true })
    for (const entry of entries) {
      const fullPath = path.join(currentDir, entry.name)
      if (entry.isDirectory()) {
        await walk(fullPath)
        continue
      }
      if (!entry.isFile()) continue
      if (!VIDEO_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) continue
      files.push({
        name: entry.name,
        path: fullPath,
      })
    }
  }

  await walk(inputDir)
  return files
}

async function listMediaFiles(inputDir) {
  const files = []

  async function walk(currentDir) {
    const entries = await fs.readdir(currentDir, { withFileTypes: true })
    for (const entry of entries) {
      const fullPath = path.join(currentDir, entry.name)
      if (entry.isDirectory()) {
        await walk(fullPath)
        continue
      }
      if (!entry.isFile()) continue
      const ext = path.extname(entry.name).toLowerCase()
      if (!COMMON_MEDIA_EXTENSIONS.has(ext)) continue
      files.push({
        name: entry.name,
        path: fullPath,
      })
    }
  }

  await walk(inputDir)
  return files
}

function sanitizeFileName(name) {
  return String(name || 'video')
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
}

function inferVideoFileNameFromUrl(url, index) {
  try {
    const u = new URL(url)
    const base = path.basename(u.pathname) || `video-${index + 1}.mp4`
    const ext = path.extname(base)
    if (VIDEO_EXTENSIONS.has(ext.toLowerCase())) {
      return sanitizeFileName(base)
    }
    return sanitizeFileName(`${base || `video-${index + 1}`}.mp4`)
  } catch (_error) {
    return `video-${String(index + 1).padStart(3, '0')}.mp4`
  }
}

async function isValidVideoFile(filePath) {
  try {
    const file = await fs.open(filePath, 'r')
    const buffer = Buffer.alloc(64)
    const { bytesRead } = await file.read(buffer, 0, 64, 0)
    await file.close()

    if (bytesRead < 12) return false
    const header = buffer.subarray(0, bytesRead)
    const asText = header.toString('utf8').toLowerCase()

    // Block obvious HTML error pages saved as video.
    if (asText.includes('<!doctype html') || asText.includes('<html')) return false

    // MP4/MOV signature
    if (header.subarray(4, 8).toString('ascii') === 'ftyp') return true
    // WebM/MKV signature
    if (
      header[0] === 0x1a &&
      header[1] === 0x45 &&
      header[2] === 0xdf &&
      header[3] === 0xa3
    ) {
      return true
    }
    // AVI signature
    if (
      header.subarray(0, 4).toString('ascii') === 'RIFF' &&
      header.subarray(8, 12).toString('ascii') === 'AVI '
    ) {
      return true
    }

    return false
  } catch (_error) {
    return false
  }
}

function probeVideoFile(filePath) {
  return new Promise((resolve) => {
    ffmpeg.ffprobe(filePath, (error, metadata) => {
      if (error) {
        resolve({ ok: false, reason: 'ffprobe_failed' })
        return
      }
      const duration = Number(metadata?.format?.duration || 0)
      const hasVideoStream = Array.isArray(metadata?.streams)
        ? metadata.streams.some((stream) => stream.codec_type === 'video')
        : false
      if (!hasVideoStream) {
        resolve({ ok: false, reason: 'no_video_stream' })
        return
      }
      if (!Number.isFinite(duration) || duration <= 0.5) {
        resolve({ ok: false, reason: 'invalid_duration' })
        return
      }
      resolve({ ok: true, duration })
    })
  })
}

function createDownloadJobId() {
  return `job-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
}

function parsePercentFromYtDlpLine(line) {
  const match = String(line || '').match(/\[download\]\s+(\d+(?:\.\d+)?)%/i)
  if (!match) return null
  const value = Number(match[1])
  if (!Number.isFinite(value)) return null
  return Math.max(0, Math.min(100, value))
}

function toProgress(total, done, currentPercent = 0) {
  if (total <= 0) return 0
  const combined = done + Math.max(0, Math.min(100, currentPercent)) / 100
  return Math.round((combined / total) * 100)
}

function splitLinesWithBuffer(chunk, trailing) {
  const text = `${trailing || ''}${String(chunk || '')}`
  const lines = text.split(/\r?\n/)
  const nextTrailing = lines.pop() || ''
  return { lines, trailing: nextTrailing }
}

function getCookieProfileFromArgs(args = []) {
  const idx = args.indexOf('--cookies-from-browser')
  if (idx < 0) return ''
  return String(args[idx + 1] || '').toLowerCase()
}

function getTikTokVideoIdFromUrl(url) {
  const match = String(url || '').match(/\/video\/(\d+)/i)
  return match ? match[1] : ''
}

function runExecFile(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { windowsHide: true, shell: false })
    let out = ''
    let err = ''
    child.stdout.on('data', (chunk) => {
      out += String(chunk || '')
    })
    child.stderr.on('data', (chunk) => {
      err += String(chunk || '')
    })
    child.on('error', (error) => reject(error))
    child.on('close', (code) => {
      if (code === 0) {
        resolve({ stdout: out, stderr: err })
        return
      }
      reject(new Error((err || out || `${command} exited with code ${code || 1}`).trim()))
    })
  })
}

async function probeUrlDownloadability(payload) {
  const {
    urls = [],
    downloadOptions = {},
  } = payload || {}
  const cleanUrls = Array.isArray(urls) ? urls.map((u) => String(u || '').trim()).filter(Boolean) : []
  if (cleanUrls.length === 0) {
    return { total: 0, checks: [] }
  }

  let binaryPath = ''
  try {
    binaryPath = await ensureBundledYtDlp()
  } catch (_error) {
    binaryPath = ''
  }
  const commandCandidates = [binaryPath, 'yt-dlp'].filter(Boolean)

  const checks = []
  for (const url of cleanUrls) {
    let finalResult = {
      url,
      ok: false,
      hasVideo: false,
      reason: 'Khong xac dinh duoc stream.',
    }

    const useBrowserCookies = downloadOptions?.useBrowserCookies !== false
    const cookiesFilePath = String(downloadOptions?.cookiesFilePath || '').trim()
    const proxyUrl = String(downloadOptions?.proxyUrl || '').trim()
    const cookieProfiles = []
    if (cookiesFilePath && fsSync.existsSync(cookiesFilePath)) {
      cookieProfiles.push(['--cookies', cookiesFilePath])
    }
    if (useBrowserCookies && browserCookieSupport.chrome) {
      cookieProfiles.push(['--cookies-from-browser', 'chrome'])
    }
    if (useBrowserCookies && browserCookieSupport.edge) {
      cookieProfiles.push(['--cookies-from-browser', 'edge'])
    }
    cookieProfiles.push([])

    let done = false
    for (const cookieProfile of cookieProfiles) {
      if (done) break
      for (const command of commandCandidates) {
        if (done) break
        try {
          const args = [
            ...cookieProfile,
            ...(proxyUrl ? ['--proxy', proxyUrl] : []),
            '--no-playlist',
            '--skip-download',
            '--dump-json',
            '--no-warnings',
            '--add-header',
            'Referer: https://www.tiktok.com/',
            '--add-header',
            'Origin: https://www.tiktok.com',
            '--user-agent',
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
            url,
          ]
          const res = await runExecFile(command, args)
          const text = String(res.stdout || '').trim()
          const lines = text.split(/\r?\n/).filter(Boolean)
          let jsonObj = null
          for (let i = lines.length - 1; i >= 0; i -= 1) {
            try {
              jsonObj = JSON.parse(lines[i])
              break
            } catch (_error) {
              continue
            }
          }
          if (!jsonObj) continue
          const formats = Array.isArray(jsonObj.formats) ? jsonObj.formats : []
          const hasVideoFromFormats = formats.some((f) => String(f?.vcodec || 'none') !== 'none')
          const rootExt = String(jsonObj.ext || '').toLowerCase()
          const rootUrl = String(jsonObj.url || '')
          const hasVideoByRoot =
            VIDEO_EXTENSIONS.has(`.${rootExt}`) ||
            /\.mp4(\?|$)|\.mov(\?|$)|\.mkv(\?|$)|\.webm(\?|$)|\.avi(\?|$)/i.test(rootUrl)
          const hasVideo = hasVideoFromFormats || hasVideoByRoot
          finalResult = hasVideo
            ? { url, ok: true, hasVideo: true, reason: 'Co video stream.' }
            : { url, ok: false, hasVideo: false, reason: 'Chi phat hien audio stream.' }
          done = true
        } catch (error) {
          const errText = error instanceof Error ? error.message : 'Probe failed.'
          if (/Could not copy Chrome cookie database/i.test(errText)) browserCookieSupport.chrome = false
          if (/Could not copy Edge cookie database|Failed to decrypt with DPAPI/i.test(errText)) {
            browserCookieSupport.edge = false
          }
          if (/HTTP Error 403|Forbidden|captcha|challenge/i.test(errText)) {
            finalResult = { url, ok: false, hasVideo: false, reason: 'Bi chan (403/challenge).' }
          } else if (/Requested format is not available/i.test(errText)) {
            finalResult = { url, ok: false, hasVideo: false, reason: 'Khong co format video phu hop.' }
          } else if (/Could not copy Chrome cookie database|Could not copy Edge cookie database|Failed to decrypt with DPAPI/i.test(errText)) {
            finalResult = { url, ok: false, hasVideo: false, reason: 'Cookie browser khong dung duoc tren may nay.' }
          } else {
            finalResult = { url, ok: false, hasVideo: false, reason: errText.split('\n')[0] || 'Probe failed.' }
          }
          // try next candidate/profile
        }
      }
    }
    checks.push(finalResult)
  }

  return {
    total: cleanUrls.length,
    downloadable: checks.filter((c) => c.ok).length,
    checks,
  }
}

async function extractTikTokMp4Candidates(url) {
  const browser = await puppeteer.launch({
    headless: 'new',
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-blink-features=AutomationControlled'],
  })
  const page = await browser.newPage()
  await page.setUserAgent(
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  )

  try {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 })
    await new Promise((resolve) => setTimeout(resolve, 3500))

    const candidates = await page.evaluate(() => {
      const result = []
      const seen = new Set()

      const pushUrl = (raw) => {
        const value = String(raw || '').replace(/\\u002F/g, '/').trim()
        if (!value || !/^https?:\/\//i.test(value)) return
        if (!/\.mp4(\?|$)/i.test(value)) return
        if (seen.has(value)) return
        seen.add(value)
        result.push(value)
      }

      const scanNode = (node) => {
        if (!node) return
        if (typeof node === 'string') {
          const matches = node.match(/https?:\/\/[^"'\\\s]+\.mp4[^"'\\\s]*/gi) || []
          for (const m of matches) pushUrl(m)
          return
        }
        if (Array.isArray(node)) {
          for (const item of node) scanNode(item)
          return
        }
        if (typeof node === 'object') {
          for (const [key, val] of Object.entries(node)) {
            if (/playAddr|downloadAddr|url/i.test(key)) scanNode(val)
            else scanNode(val)
          }
        }
      }

      const scriptNodes = Array.from(document.querySelectorAll('script'))
      for (const script of scriptNodes) {
        const text = script.textContent || ''
        if (!text) continue
        scanNode(text)
        if (text.startsWith('{') || text.startsWith('[')) {
          try {
            scanNode(JSON.parse(text))
          } catch (_error) {
            // ignore
          }
        }
      }
      return result
    })

    return candidates
  } finally {
    await browser.close()
  }
}

async function downloadFromDirectVideoUrl(videoUrl, outputPath) {
  const response = await axios.get(videoUrl, {
    responseType: 'stream',
    timeout: 120000,
    maxRedirects: 5,
    headers: {
      Referer: 'https://www.tiktok.com/',
      Origin: 'https://www.tiktok.com',
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
    },
  })
  await new Promise((resolve, reject) => {
    const writer = fsSync.createWriteStream(outputPath)
    response.data.pipe(writer)
    writer.on('finish', resolve)
    writer.on('error', reject)
  })
}

async function tryTikTokPuppeteerFallback(url, outputDir, idx, onProgressLine) {
  if (!/tiktok\.com/i.test(String(url || ''))) {
    return { ok: false, message: '' }
  }
  try {
    onProgressLine('Trying fallback downloader: puppeteer extraction...')
    const candidates = await extractTikTokMp4Candidates(url)
    if (!candidates.length) {
      return { ok: false, message: 'Khong tim thay direct mp4 URL tu trang TikTok.' }
    }

    const videoId = getTikTokVideoIdFromUrl(url) || String(idx + 1)
    for (let i = 0; i < candidates.length; i += 1) {
      const outName = sanitizeFileName(`tiktok-${videoId}-fallback-${i + 1}.mp4`)
      const outPath = ensureOutputPath(path.join(outputDir, outName))
      try {
        await downloadFromDirectVideoUrl(candidates[i], outPath)
        const valid = await isValidVideoFile(outPath)
        if (!valid) {
          await fs.unlink(outPath).catch(() => undefined)
          continue
        }
        const probe = await probeVideoFile(outPath)
        if (!probe.ok) {
          await fs.unlink(outPath).catch(() => undefined)
          continue
        }
        onProgressLine(`Fallback puppeteer download success: ${path.basename(outPath)}`)
        return {
          ok: true,
          file: { name: path.basename(outPath), path: outPath },
        }
      } catch (_error) {
        await fs.unlink(outPath).catch(() => undefined)
      }
    }
    return { ok: false, message: 'Fallback puppeteer da thu nhung khong lay duoc video hop le.' }
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : 'Puppeteer fallback failed.',
    }
  }
}

function collectRecentJobLogs(job, line) {
  if (!line) return
  job.logs.push(line)
  if (job.logs.length > 120) {
    job.logs.shift()
  }
}

function runYtDlpDownload({ url, outputDir, onProgressLine, options = {} }) {
  return (async () => {
    let bundledBinaryPath = ''
    try {
      bundledBinaryPath = await ensureBundledYtDlp()
    } catch (error) {
      onProgressLine(
        `Failed to auto-download yt-dlp binary: ${error instanceof Error ? error.message : 'unknown error'}`,
      )
    }

    return new Promise((resolve, reject) => {
    const outputTemplate = path.join(outputDir, '%(title).160B [%(id)s].%(ext)s')
    const baseArgs = [
      '--no-playlist',
      '--newline',
      '--restrict-filenames',
      '--ffmpeg-location',
      path.dirname(ffmpegPath),
      '--add-header',
      'Referer: https://www.tiktok.com/',
      '--add-header',
      'Origin: https://www.tiktok.com',
      '--user-agent',
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
      '--merge-output-format',
      'mp4',
      '-o',
      outputTemplate,
    ]
    const useBrowserCookies = options.useBrowserCookies !== false
    const cookiesFilePath = String(options.cookiesFilePath || '').trim()
    const proxyUrl = String(options.proxyUrl || '').trim()

    const cookieProfiles = []
    if (cookiesFilePath && fsSync.existsSync(cookiesFilePath)) {
      cookieProfiles.push(['--cookies', cookiesFilePath])
    }
    if (useBrowserCookies && browserCookieSupport.chrome) {
      cookieProfiles.push(['--cookies-from-browser', 'chrome'])
    }
    if (useBrowserCookies && browserCookieSupport.edge) {
      cookieProfiles.push(['--cookies-from-browser', 'edge'])
    }
    cookieProfiles.push([])

    const formatProfiles = [
      ['-f', 'bv*+ba/b'],
      ['-f', 'bestvideo+bestaudio/best'],
      ['-f', 'best'],
    ]

    const argProfiles = []
    for (const cookieProfile of cookieProfiles) {
      for (const formatProfile of formatProfiles) {
        argProfiles.push([
          ...cookieProfile,
          ...(proxyUrl ? ['--proxy', proxyUrl] : []),
          ...baseArgs,
          ...formatProfile,
          url,
        ])
      }
    }

    const candidates = []
    const candidateCommands = []
    if (bundledBinaryPath) candidateCommands.push(bundledBinaryPath)
    candidateCommands.push('yt-dlp')
    for (const argsProfile of argProfiles) {
      for (const command of candidateCommands) {
        candidates.push({ command, args: argsProfile })
      }
    }

    const runCandidate = (candidateIndex) => {
      if (candidateIndex === 0) {
        // reset for each invocation
        runCandidate.lastErrorText = ''
      }
      if (candidateIndex >= candidates.length) {
        reject(
          new Error(
            runCandidate.lastErrorText ||
              'Khong tim thay yt-dlp hoac khong tai duoc video tu URL nay.',
          ),
        )
        return
      }
      const candidate = candidates[candidateIndex]
      const cookieProfile = getCookieProfileFromArgs(candidate.args)
      if (cookieProfile === 'chrome' && !browserCookieSupport.chrome) {
        runCandidate(candidateIndex + 1)
        return
      }
      if (cookieProfile === 'edge' && !browserCookieSupport.edge) {
        runCandidate(candidateIndex + 1)
        return
      }
      const child = spawn(candidate.command, candidate.args, {
        windowsHide: true,
        shell: false,
      })

      let stdTrailing = ''
      let errTrailing = ''
      let spawnError = null
      let lastOutputLine = ''

      child.stdout.on('data', (chunk) => {
        const parts = splitLinesWithBuffer(chunk, stdTrailing)
        stdTrailing = parts.trailing
        for (const line of parts.lines) {
          const trimmed = String(line || '').trim()
          if (trimmed) lastOutputLine = trimmed
          onProgressLine(line)
        }
      })

      child.stderr.on('data', (chunk) => {
        const parts = splitLinesWithBuffer(chunk, errTrailing)
        errTrailing = parts.trailing
        for (const line of parts.lines) {
          const trimmed = String(line || '').trim()
          if (trimmed) lastOutputLine = trimmed
          onProgressLine(line)
        }
      })

      child.on('error', (error) => {
        spawnError = error
      })

      child.on('close', (code) => {
        if (stdTrailing) onProgressLine(stdTrailing)
        if (errTrailing) onProgressLine(errTrailing)
        if (String(stdTrailing || '').trim()) lastOutputLine = String(stdTrailing || '').trim()
        if (String(errTrailing || '').trim()) lastOutputLine = String(errTrailing || '').trim()
        if (code === 0 && !spawnError) {
          resolve()
          return
        }

        const errText = String(
          (spawnError && spawnError.message) ||
            lastOutputLine ||
            (errTrailing && errTrailing.trim()) ||
            (stdTrailing && stdTrailing.trim()) ||
            '',
        )
        runCandidate.lastErrorText = errText
        const shouldFallback =
          /ENOENT|not recognized as an internal|is not recognized/i.test(
            errText,
          )
        const formatUnavailable = /Requested format is not available/i.test(errText)
        const chromeCookieCopyFailed = /Could not copy Chrome cookie database/i.test(errText)
        const edgeCookieCopyFailed = /Could not copy Edge cookie database/i.test(errText)
        const edgeCookieDpapiFailed = /Failed to decrypt with DPAPI/i.test(errText)
        if (chromeCookieCopyFailed) {
          browserCookieSupport.chrome = false
          onProgressLine('Chrome cookies unavailable on this machine/session. Skip chrome-cookie profile.')
          runCandidate(candidateIndex + 1)
          return
        }
        if (edgeCookieCopyFailed || edgeCookieDpapiFailed) {
          browserCookieSupport.edge = false
          onProgressLine('Edge cookies unavailable (DPAPI/decrypt issue). Skip edge-cookie profile.')
          runCandidate(candidateIndex + 1)
          return
        }
        if (formatUnavailable) {
          onProgressLine(`Format not available with current profile (${candidate.command}). Trying fallback format...`)
          runCandidate(candidateIndex + 1)
          return
        }
        const maybeTiktokBlocked = /HTTP Error 403|Forbidden|challenge cookie|login required|captcha/i.test(
          errText,
        )
        if (maybeTiktokBlocked) {
          onProgressLine(
            `TikTok may be blocking this attempt (${candidate.command}). Trying next profile...`,
          )
          runCandidate(candidateIndex + 1)
          return
        }
        if (shouldFallback) {
          runCandidate(candidateIndex + 1)
          return
        }
        reject(
          new Error(
            errText || `${candidate.command} exited with code ${code || 1}`,
          ),
        )
      })
    }

    runCandidate(0)
    })
  })()
}

async function downloadSingleUrlWithYtDlp(url, outputDir, job, idx, total, options = {}) {
  const before = await listMediaFiles(outputDir).catch(() => [])
  const beforeSet = new Set(before.map((item) => item.path))
  let currentPercent = 0

  try {
    await runYtDlpDownload({
      url,
      outputDir,
      options,
      onProgressLine: (line) => {
        const trimmed = String(line || '').trim()
        if (!trimmed) return
        collectRecentJobLogs(job, trimmed)
        const maybePercent = parsePercentFromYtDlpLine(trimmed)
        if (maybePercent !== null) {
          currentPercent = maybePercent
          job.progress = toProgress(total, idx, maybePercent)
        }
      },
    })
  } catch (error) {
    const fallback = await tryTikTokPuppeteerFallback(url, outputDir, idx, (line) =>
      collectRecentJobLogs(job, line),
    )
    if (fallback.ok && fallback.file) {
      return {
        ok: true,
        url,
        files: [fallback.file],
      }
    }
    return {
      ok: false,
      url,
      message:
        fallback.message ||
        (error instanceof Error ? error.message : 'Download failed.'),
      files: [],
    }
  }

  const after = await listMediaFiles(outputDir).catch(() => [])
  const created = after.filter((item) => !beforeSet.has(item.path))
  const tiktokVideoId = getTikTokVideoIdFromUrl(url)
  const relatedExisting = tiktokVideoId
    ? after.filter((item) => item.name.includes(`[${tiktokVideoId}]`))
    : []
  if (created.length === 0) {
    const relatedVideos = relatedExisting.filter((item) =>
      VIDEO_EXTENSIONS.has(path.extname(item.path).toLowerCase()),
    )
    if (relatedVideos.length > 0) {
      return {
        ok: true,
        url,
        files: relatedVideos,
      }
    }
    const relatedAudio = relatedExisting.filter(
      (item) => !VIDEO_EXTENSIONS.has(path.extname(item.path).toLowerCase()),
    )
    if (relatedAudio.length > 0) {
      const fallback = await tryTikTokPuppeteerFallback(url, outputDir, idx, (line) =>
        collectRecentJobLogs(job, line),
      )
      if (fallback.ok && fallback.file) {
        return {
          ok: true,
          url,
          files: [fallback.file],
        }
      }
      return {
        ok: false,
        url,
        message: `URL nay chi co audio da ton tai (${path.basename(relatedAudio[0].path)}), khong co video stream de xu ly.${fallback.message ? ` Fallback: ${fallback.message}` : ''}`,
        files: [],
      }
    }
    const fallbackName = inferVideoFileNameFromUrl(url, idx)
    return {
      ok: false,
      url,
      message: `Khong tim thay file moi sau khi tai (${fallbackName}).`,
      files: [],
    }
  }

  const validVideos = []
  const createdAudioOnly = []
  for (const item of created) {
    const ext = path.extname(item.path).toLowerCase()
    if (!VIDEO_EXTENSIONS.has(ext)) {
      createdAudioOnly.push(item.path)
      continue
    }
    const validFile = await isValidVideoFile(item.path)
    if (!validFile) continue
    const probe = await probeVideoFile(item.path)
    if (!probe.ok) continue
    validVideos.push(item)
  }

  if (validVideos.length === 0) {
    if (createdAudioOnly.length > 0) {
      const fallback = await tryTikTokPuppeteerFallback(url, outputDir, idx, (line) =>
        collectRecentJobLogs(job, line),
      )
      if (fallback.ok && fallback.file) {
        return {
          ok: true,
          url,
          files: [fallback.file],
        }
      }
      return {
        ok: false,
        url,
        message: `URL nay chi tai duoc audio (${path.basename(createdAudioOnly[0])}), khong co video stream de xu ly.${fallback.message ? ` Fallback: ${fallback.message}` : ''}`,
        files: [],
      }
    }
    const fallback = await tryTikTokPuppeteerFallback(url, outputDir, idx, (line) =>
      collectRecentJobLogs(job, line),
    )
    if (fallback.ok && fallback.file) {
      return {
        ok: true,
        url,
        files: [fallback.file],
      }
    }
    return {
      ok: false,
      url,
      message: `Tai xong nhung file video khong hop le/khong phat duoc.${fallback.message ? ` Fallback: ${fallback.message}` : ''}`,
      files: [],
    }
  }

  return {
    ok: true,
    url,
    files: validVideos,
  }
}

function getDownloadJobStatus(jobId) {
  const job = downloadJobs.get(jobId)
  if (!job) {
    return {
      ok: false,
      message: 'Khong tim thay download job.',
    }
  }
  return {
    ok: true,
    job: {
      id: job.id,
      status: job.status,
      outputDir: job.outputDir,
      total: job.total,
      completed: job.completed,
      failed: job.failed,
      progress: job.progress,
      logs: job.logs,
      results: job.results,
      videos: job.videos,
      message: job.message || '',
    },
  }
}

async function runDownloadJob(job) {
  for (let i = 0; i < job.urls.length; i += 1) {
    const url = job.urls[i]
    if (!/^https?:\/\//i.test(url)) {
      job.failed += 1
      job.results.push({ ok: false, url, message: 'URL khong hop le.' })
      job.progress = toProgress(job.total, job.completed + job.failed, 0)
      continue
    }

    try {
      const result = await downloadSingleUrlWithYtDlp(
        url,
        job.outputDir,
        job,
        i,
        job.total,
        job.downloadOptions || {},
      )
      if (!result.ok) {
        job.failed += 1
        job.results.push({ ok: false, url, message: result.message || 'Tai video that bai.' })
      } else {
        job.completed += 1
        const newFiles = result.files || []
        for (const file of newFiles) {
          if (!job.videos.some((v) => v.path === file.path)) {
            job.videos.push(file)
          }
        }
        job.results.push({
          ok: true,
          url,
          filePaths: newFiles.map((f) => f.path),
        })
      }
    } catch (error) {
      const errorText = error instanceof Error ? error.message : 'Download failed.'
      const missingBinary =
        /ENOENT|not recognized as an internal|spawn yt-dlp|executable file not found/i.test(errorText)
      job.failed += 1
      job.results.push({
        ok: false,
        url,
        message: missingBinary
          ? 'Khong tim thay yt-dlp. Vui long cai yt-dlp va them vao PATH.'
          : errorText,
      })
    }
    job.progress = toProgress(job.total, job.completed + job.failed, 0)
  }

  if (job.completed > 0) {
    job.status = job.failed > 0 ? 'completed_with_errors' : 'completed'
    job.message = `Da tai ${job.completed}/${job.total} URL.`
    return
  }
  job.status = 'failed'
  job.message = 'Khong tai duoc video nao.'
}

async function startUrlDownloadJob(payload) {
  const { urls = [], outputDir, ownershipConfirmed = false, downloadOptions = {} } = payload || {}
  if (!ownershipConfirmed) {
    throw new Error('Ban phai xac nhan quyen so huu/duoc cap phep su dung truoc khi download.')
  }
  const cleanUrls = Array.isArray(urls)
    ? urls.map((u) => String(u || '').trim()).filter(Boolean)
    : []
  if (cleanUrls.length === 0) {
    throw new Error('Chua co URL video nao.')
  }

  const resolvedOutputDir = String(outputDir || '').trim() || (await resolveDefaultDownloadDir())
  await fs.mkdir(resolvedOutputDir, { recursive: true })
  const jobId = createDownloadJobId()
  const job = {
    id: jobId,
    status: 'running',
    outputDir: resolvedOutputDir,
    urls: cleanUrls,
    total: cleanUrls.length,
    completed: 0,
    failed: 0,
    progress: 0,
    logs: [],
    results: [],
    videos: [],
    message: '',
    downloadOptions: {
      useBrowserCookies: downloadOptions?.useBrowserCookies !== false,
      cookiesFilePath: String(downloadOptions?.cookiesFilePath || ''),
      proxyUrl: String(downloadOptions?.proxyUrl || ''),
    },
  }
  downloadJobs.set(jobId, job)
  runDownloadJob(job).catch((error) => {
    job.status = 'failed'
    job.message = error instanceof Error ? error.message : 'Download job failed.'
  })
  return { jobId }
}

async function downloadVideosFromUrls(payload) {
  const started = await startUrlDownloadJob(payload)
  while (true) {
    const status = getDownloadJobStatus(started.jobId)
    if (!status.ok || !status.job) {
      return { total: 0, success: 0, downloaded: [] }
    }
    if (status.job.status === 'running') {
      await new Promise((resolve) => setTimeout(resolve, 500))
      continue
    }
    const downloaded = status.job.results.map((item) => ({
      url: item.url,
      ok: Boolean(item.ok),
      filePath: (item.filePaths || [])[0] || '',
      message: item.message || '',
    }))
    return {
      total: status.job.total,
      success: status.job.completed,
      downloaded,
    }
  }
}

function getVideoDuration(filePath) {
  return new Promise((resolve, reject) => {
    ffmpeg.ffprobe(filePath, (error, metadata) => {
      if (error) {
        reject(error)
        return
      }
      resolve(Number(metadata?.format?.duration || 0))
    })
  })
}

function ensureOutputPath(basePath) {
  if (!fsSync.existsSync(basePath)) return basePath
  const parsed = path.parse(basePath)
  let nextIndex = 1
  while (nextIndex < 10000) {
    const candidate = path.join(parsed.dir, `${parsed.name}-${nextIndex}${parsed.ext}`)
    if (!fsSync.existsSync(candidate)) return candidate
    nextIndex += 1
  }
  return path.join(parsed.dir, `${parsed.name}-${Date.now()}${parsed.ext}`)
}

function escapeDrawTextValue(value) {
  return String(value || '')
    .replace(/\\/g, '\\\\')
    .replace(/:/g, '\\:')
    .replace(/'/g, "\\'")
}

function buildWatermarkOverlayPosition(position) {
  const key = String(position || 'bottom-right').toLowerCase()
  if (key === 'top-left') return '20:20'
  if (key === 'top-right') return 'W-w-20:20'
  if (key === 'bottom-left') return '20:H-h-20'
  if (key === 'center') return '(W-w)/2:(H-h)/2'
  return 'W-w-20:H-h-20'
}

function runFfmpegProcess({
  inputPath,
  outputPath,
  startSec,
  endSec,
  targetWidth,
  targetHeight,
  cropToFill,
  addBlurBackground,
  watermarkText,
  watermarkImagePath,
  watermarkPosition,
  watermarkOpacity,
}) {
  return new Promise((resolve, reject) => {
    const cmd = ffmpeg()
      .input(inputPath)
      .videoCodec('libx264')
      .audioCodec('aac')
      .outputOptions(['-preset veryfast', '-movflags +faststart', '-pix_fmt yuv420p'])

    if (startSec > 0) {
      cmd.inputOptions([`-ss ${startSec}`])
    }
    if (endSec > 0 && endSec > startSec) {
      cmd.duration(endSec - startSec)
    }

    if (watermarkImagePath && fsSync.existsSync(watermarkImagePath)) {
      cmd.input(watermarkImagePath)
    }

    const filters = []
    const normalizedW = Math.max(64, Number(targetWidth) || 1080)
    const normalizedH = Math.max(64, Number(targetHeight) || 1920)

    if (addBlurBackground) {
      filters.push(
        `[0:v]scale=${normalizedW}:${normalizedH}:force_original_aspect_ratio=increase,crop=${normalizedW}:${normalizedH},boxblur=20:10[bg]`,
      )
      filters.push(`[0:v]scale=${normalizedW}:${normalizedH}:force_original_aspect_ratio=decrease[fg]`)
      filters.push('[bg][fg]overlay=(W-w)/2:(H-h)/2[v0]')
    } else if (cropToFill) {
      filters.push(
        `[0:v]scale=${normalizedW}:${normalizedH}:force_original_aspect_ratio=increase,crop=${normalizedW}:${normalizedH}[v0]`,
      )
    } else {
      filters.push(
        `[0:v]scale=${normalizedW}:${normalizedH}:force_original_aspect_ratio=decrease,pad=${normalizedW}:${normalizedH}:(ow-iw)/2:(oh-ih)/2:black[v0]`,
      )
    }

    const opacity = Math.min(1, Math.max(0.15, Number(watermarkOpacity) || 0.8))
    const overlayPos = buildWatermarkOverlayPosition(watermarkPosition)

    if (watermarkImagePath && fsSync.existsSync(watermarkImagePath)) {
      filters.push(`[1:v]scale=180:-1,format=rgba,colorchannelmixer=aa=${opacity}[wm]`)
      filters.push(`[v0][wm]overlay=${overlayPos}[v1]`)
    } else {
      filters.push('[v0]copy[v1]')
    }

    if (watermarkText && watermarkText.trim()) {
      const safeText = escapeDrawTextValue(watermarkText)
      filters.push(
        `[v1]drawtext=text='${safeText}':x=w-tw-30:y=h-th-30:fontsize=30:fontcolor=white@${opacity}:box=1:boxcolor=black@0.4:boxborderw=8[vout]`,
      )
      cmd.complexFilter(filters, ['vout'])
    } else {
      cmd.complexFilter(filters, ['v1'])
    }

    cmd.save(outputPath).on('end', resolve).on('error', reject)
  })
}

async function processVideos(payload) {
  const {
    inputDir,
    outputDir,
    filePaths = [],
    ownershipConfirmed = false,
    startSec = 0,
    endSec = 0,
    targetWidth = 1080,
    targetHeight = 1920,
    cropToFill = true,
    addBlurBackground = true,
    watermarkText = '',
    watermarkImagePath = '',
    watermarkPosition = 'bottom-right',
    watermarkOpacity = 0.8,
  } = payload

  if (!outputDir) {
    throw new Error('Thieu thu muc output.')
  }
  if (!ownershipConfirmed) {
    throw new Error('Ban phai xac nhan so huu/duoc phep su dung video truoc khi xu ly.')
  }

  await fs.mkdir(outputDir, { recursive: true })
  const directFiles = Array.isArray(filePaths)
    ? filePaths
        .map((item) => String(item || '').trim())
        .filter(Boolean)
        .filter((item) => fsSync.existsSync(item))
        .filter((item) => VIDEO_EXTENSIONS.has(path.extname(item).toLowerCase()))
        .map((item) => ({ path: item, name: path.basename(item) }))
    : []
  const videos = directFiles.length > 0 ? directFiles : inputDir ? await listVideos(inputDir) : []
  if (videos.length === 0) {
    throw new Error('Khong tim thay video nao de xu ly.')
  }

  const outputs = []
  const errors = []
  for (const video of videos) {
    const outName = `${path.parse(video.name).name}-processed.mp4`
    const outPath = ensureOutputPath(path.join(outputDir, outName))
    try {
      const rawStart = Math.max(0, Number(startSec) || 0)
      const requestedEnd = Math.max(0, Number(endSec) || 0)
      const duration = await getVideoDuration(video.path).catch(() => 0)
      const safeEnd = requestedEnd > 0 ? Math.min(requestedEnd, duration || requestedEnd) : 0
      const safeStart = safeEnd > 0 ? Math.min(rawStart, Math.max(0, safeEnd - 0.1)) : rawStart

      await runFfmpegProcess({
        inputPath: video.path,
        outputPath: outPath,
        startSec: safeStart,
        endSec: safeEnd,
        targetWidth: Number(targetWidth) || 1080,
        targetHeight: Number(targetHeight) || 1920,
        cropToFill: Boolean(cropToFill),
        addBlurBackground: Boolean(addBlurBackground),
        watermarkText: watermarkText || '',
        watermarkImagePath: watermarkImagePath || '',
        watermarkPosition: watermarkPosition || 'bottom-right',
        watermarkOpacity: Number(watermarkOpacity) || 0.8,
      })
      outputs.push(outPath)
    } catch (error) {
      errors.push({
        inputPath: video.path,
        message: error instanceof Error ? error.message : 'Video processing failed.',
      })
    }
  }

  return {
    total: videos.length,
    success: outputs.length,
    failed: errors.length,
    outputs,
    errors,
  }
}

async function batchRename(payload) {
  const { targetDir, prefix = 'video', startNumber = 1 } = payload
  if (!targetDir) throw new Error('Thieu thu muc can rename.')

  const videos = await listVideos(targetDir)
  if (videos.length === 0) throw new Error('Khong co video de rename.')

  let index = Number(startNumber) || 1
  const renamed = []
  for (const video of videos) {
    const ext = path.extname(video.name)
    const nextName = `${prefix}-${String(index).padStart(3, '0')}${ext}`
    const nextPath = path.join(targetDir, nextName)
    await fs.rename(video.path, nextPath)
    renamed.push({ from: video.name, to: nextName })
    index += 1
  }

  return { total: renamed.length, renamed }
}

async function exportVideos(payload) {
  const { filePaths = [], exportDir, prefix = '' } = payload || {}
  if (!exportDir) throw new Error('Thieu thu muc export.')
  const validPaths = Array.isArray(filePaths)
    ? filePaths.map((p) => String(p || '').trim()).filter(Boolean)
    : []
  if (validPaths.length === 0) throw new Error('Khong co video nao de export.')

  await fs.mkdir(exportDir, { recursive: true })
  const exported = []
  for (const sourcePath of validPaths) {
    if (!fsSync.existsSync(sourcePath)) {
      exported.push({ sourcePath, ok: false, message: 'File khong ton tai.' })
      continue
    }
    const baseName = path.basename(sourcePath)
    const nextName = sanitizeFileName(prefix ? `${prefix}-${baseName}` : baseName)
    const targetPath = ensureOutputPath(path.join(exportDir, nextName))
    try {
      await fs.copyFile(sourcePath, targetPath)
      exported.push({ sourcePath, ok: true, outputPath: targetPath })
    } catch (error) {
      exported.push({
        sourcePath,
        ok: false,
        message: error instanceof Error ? error.message : 'Export failed.',
      })
    }
  }

  return {
    total: validPaths.length,
    success: exported.filter((item) => item.ok).length,
    exported,
  }
}

function fallbackCaptionHashtags(topic, platform) {
  const base = topic || 'video moi'
  return {
    caption: `${base} - chia se nhanh cho creator. Luu lai de ap dung ngay.`,
    hashtags: platform === 'youtube' ? ['#shorts', '#contentcreator', '#videoediting'] : ['#tiktok', '#creator', '#videotips'],
  }
}

async function generateCaptionHashtags(payload) {
  const { topic = '', platform = 'tiktok', apiKey = '' } = payload
  if (!apiKey) return fallbackCaptionHashtags(topic, platform)

  const client = new OpenAI({ apiKey })
  try {
    const res = await client.responses.create({
      model: 'gpt-4.1-mini',
      input: `Viet 1 caption ngan va 8 hashtag cho bai ${platform}. Chu de: ${topic}. Tra ve JSON {"caption":"...","hashtags":["#..."]}`,
      max_output_tokens: 400,
    })
    const parsed = JSON.parse(res.output_text || '{}')
    if (!parsed.caption || !Array.isArray(parsed.hashtags)) {
      return fallbackCaptionHashtags(topic, platform)
    }
    return {
      caption: parsed.caption,
      hashtags: parsed.hashtags,
    }
  } catch (_error) {
    return fallbackCaptionHashtags(topic, platform)
  }
}

async function createUploadSchedule(payload) {
  const { outputDir, platform = 'tiktok', startDateTime, intervalMinutes = 120, items = [] } = payload
  if (!outputDir) throw new Error('Thieu thu muc luu schedule.')
  await fs.mkdir(outputDir, { recursive: true })

  const start = startDateTime ? new Date(startDateTime) : new Date()
  const schedule = items.map((item, idx) => {
    const date = new Date(start.getTime() + idx * Number(intervalMinutes || 120) * 60 * 1000)
    return {
      platform,
      filePath: item.filePath || '',
      caption: item.caption || '',
      hashtags: item.hashtags || [],
      publishAt: date.toISOString(),
      status: 'planned',
      note: 'Upload via official platform APIs only.',
    }
  })

  const filePath = path.join(outputDir, `upload-schedule-${Date.now()}.json`)
  await fs.writeFile(filePath, JSON.stringify(schedule, null, 2), 'utf-8')
  return { filePath, total: schedule.length }
}

module.exports = {
  listVideos,
  downloadVideosFromUrls,
  startUrlDownloadJob,
  getDownloadJobStatus,
  probeUrlDownloadability,
  processVideos,
  batchRename,
  exportVideos,
  generateCaptionHashtags,
  createUploadSchedule,
}
