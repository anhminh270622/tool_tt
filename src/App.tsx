import { useMemo, useState } from 'react'

type ProcessedResult = {
  total: number
  success: number
  failed: number
  outputs: string[]
  errors: Array<{ inputPath: string; message: string }>
}

export function App() {
  const SCRAPED_PAGE_SIZE = 24
  const [inputDir, setInputDir] = useState('')
  const [outputDir, setOutputDir] = useState('')
  const [exportDir, setExportDir] = useState('')
  const [watermarkImagePath, setWatermarkImagePath] = useState('')
  const [videos, setVideos] = useState<VideoItem[]>([])
  const [processed, setProcessed] = useState<ProcessedResult>({
    total: 0,
    success: 0,
    failed: 0,
    outputs: [],
    errors: [],
  })

  const [ownershipConfirmed, setOwnershipConfirmed] = useState(false)
  const [startSec, setStartSec] = useState(0)
  const [endSec, setEndSec] = useState(0)
  const [targetWidth, setTargetWidth] = useState(1080)
  const [targetHeight, setTargetHeight] = useState(1920)
  const [cropToFill, setCropToFill] = useState(true)
  const [addBlurBackground, setAddBlurBackground] = useState(true)
  const [watermarkText, setWatermarkText] = useState('')
  const [watermarkPosition, setWatermarkPosition] = useState<
    'top-left' | 'top-right' | 'bottom-left' | 'bottom-right' | 'center'
  >('bottom-right')
  const [watermarkOpacity, setWatermarkOpacity] = useState(0.8)

  const [renamePrefix, setRenamePrefix] = useState('clip')
  const [renameStart, setRenameStart] = useState(1)
  const [urlInputText, setUrlInputText] = useState('')
  const [urlDownloadDir, setUrlDownloadDir] = useState('')
  const [downloadProgress, setDownloadProgress] = useState(0)
  const [downloadStatusText, setDownloadStatusText] = useState('')
  const [downloadErrorsText, setDownloadErrorsText] = useState('')
  const [downloadLogsText, setDownloadLogsText] = useState('')
  const [downloadRunning, setDownloadRunning] = useState(false)

  const [topic, setTopic] = useState('')
  const [platform, setPlatform] = useState<'tiktok' | 'youtube'>('tiktok')
  const [caption, setCaption] = useState('')
  const [hashtags, setHashtags] = useState('')
  const [exportPrefix] = useState('')
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const [activeTab, setActiveTab] = useState<'library' | 'downloader' | 'processor' | 'tools'>('downloader')

  const [tiktokChannelUrl, setTiktokChannelUrl] = useState('')
  const [scrapeScrollRounds, setScrapeScrollRounds] = useState(10)
  const [scrapedVideos, setScrapedVideos] = useState<
    Array<{ url: string; id: string; cover?: string; views?: string; selected?: boolean }>
  >([])
  const [scraping, setScraping] = useState(false)
  const [scrapedPage, setScrapedPage] = useState(1)

  const importedCount = videos.length
  const processedCount = processed.outputs.length
  const exportCandidates = useMemo(() => {
    if (processed.outputs.length > 0) return processed.outputs
    return videos.map((video) => video.path)
  }, [processed.outputs, videos])
  const totalScrapedPages = Math.max(1, Math.ceil(scrapedVideos.length / SCRAPED_PAGE_SIZE))
  const pageSafe = Math.min(scrapedPage, totalScrapedPages)
  const pagedScrapedVideos = useMemo(() => {
    const start = (pageSafe - 1) * SCRAPED_PAGE_SIZE
    return scrapedVideos.slice(start, start + SCRAPED_PAGE_SIZE)
  }, [scrapedVideos, pageSafe, SCRAPED_PAGE_SIZE])

  const pickFolder = async (title: string, onSelect: (next: string) => void) => {
    const result = await window.reviewTool.pickFolder(title)
    if (result.ok && result.path) {
      onSelect(result.path)
    }
  }

  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

  const mergeUniqueVideos = (current: VideoItem[], next: VideoItem[]) => {
    const byPath = new Map<string, VideoItem>()
    for (const item of current) byPath.set(item.path, item)
    for (const item of next) byPath.set(item.path, item)
    return Array.from(byPath.values())
  }

  const pickWatermarkFile = async () => {
    const result = await window.reviewTool.pickFile({
      title: 'Select watermark image',
      filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp'] }],
    })
    if (result.ok && result.path) {
      setWatermarkImagePath(result.path)
    }
  }

  const onImportVideos = async () => {
    if (!inputDir) {
      setMessage('Select an input folder first.')
      return
    }
    setBusy(true)
    try {
      const result = await window.reviewTool.scanVideos(inputDir)
      if (!result.ok) {
        setMessage(result.message || 'Failed to import videos.')
        return
      }
      const nextVideos = result.videos || []
      setVideos(nextVideos)
      setMessage(`Imported ${nextVideos.length} videos from ${inputDir}.`)
    } finally {
      setBusy(false)
    }
  }

  const onScrapeChannel = async () => {
    if (!tiktokChannelUrl.trim()) {
      setMessage('Enter a TikTok channel URL.')
      return
    }
    setScraping(true)
    setBusy(true)
    try {
      const result = await window.reviewTool.scrapeTikTokChannel({
        channelUrl: tiktokChannelUrl,
        maxScrollRounds: scrapeScrollRounds,
      })
      if (!result.ok) {
        setMessage(result.message || 'Failed to scrape channel.')
        return
      }
      setScrapedVideos((result.videos || []).map((v) => ({ ...v, selected: true })))
      setScrapedPage(1)
      setMessage(`Found ${result.videos?.length || 0} videos on channel.`)
    } finally {
      setScraping(false)
      setBusy(false)
    }
  }

  const onDownloadScraped = async () => {
    const selected = scrapedVideos.filter((v) => v.selected).map((v) => v.url)
    if (selected.length === 0) {
      setMessage('Select at least one video to download.')
      return
    }
    setUrlInputText(selected.join('\n'))
    // Wait for state to update
    setTimeout(() => {
      onImportFromUrl()
    }, 100)
  }

  const toggleScrapedVideo = (id: string) => {
    setScrapedVideos((prev) => prev.map((v) => (v.id === id ? { ...v, selected: !v.selected } : v)))
  }

  const toggleAllScraped = (selected: boolean) => {
    setScrapedVideos((prev) => prev.map((v) => ({ ...v, selected })))
  }

  const toggleCurrentPageScraped = (selected: boolean) => {
    const pageIds = new Set(pagedScrapedVideos.map((v) => v.id))
    setScrapedVideos((prev) =>
      prev.map((v) => (pageIds.has(v.id) ? { ...v, selected } : v)),
    )
  }

  const onImportFromUrl = async () => {
    const urls = urlInputText
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
    const targetDir = (urlDownloadDir || inputDir).trim()

    if (urls.length === 0) {
      setMessage('Add at least one video URL.')
      return
    }
    setDownloadRunning(true)
    setDownloadProgress(0)
    setDownloadErrorsText('')
    setDownloadLogsText('')
    setDownloadStatusText('Starting yt-dlp download job...')

    const started = await window.reviewTool.startUrlDownloadJob({
      urls,
      outputDir: targetDir,
      ownershipConfirmed: true,
    })
    if (!started.ok || !started.jobId) {
      setDownloadRunning(false)
      setMessage(started.message || 'Failed to start URL import.')
      return
    }

    const jobId = started.jobId
    while (true) {
      await sleep(800)
      const status = await window.reviewTool.getUrlDownloadJobStatus(jobId)
      if (!status.ok || !status.job) {
        setDownloadRunning(false)
        setMessage(status.message || 'Cannot get download progress.')
        return
      }
      const job = status.job
      setDownloadProgress(job.progress || 0)
      setDownloadStatusText(job.message || `Downloading... ${job.completed}/${job.total}`)
      setDownloadLogsText((job.logs || []).slice(-20).join('\n'))
      const failed = (job.results || []).filter((item) => !item.ok)
      setDownloadErrorsText(failed.map((item) => `${item.url} | ${item.message || 'Download failed'}`).join('\n'))

      if (job.status === 'running') continue

      const downloadedVideos = job.videos || []
      if (downloadedVideos.length > 0) {
        setVideos((prev) => mergeUniqueVideos(prev, downloadedVideos))
        if (!inputDir) setInputDir(job.outputDir)
      }
      setDownloadRunning(false)
      setMessage(
        job.completed > 0
          ? `URL import done: ${job.completed}/${job.total} downloaded. ${job.failed > 0 ? `Failed: ${job.failed}. ` : ''}Added to processing queue.`
          : `URL import done: 0/${job.total} downloaded. Failed: ${job.failed}. Check download logs/errors.`,
      )
      return
    }
  }

  const onProcessVideos = async () => {
    if (!outputDir) {
      setMessage('Select output folder before processing.')
      return
    }
    if (videos.length === 0 && !inputDir) {
      setMessage('Import videos from local folder or URL before processing.')
      return
    }
    if (!ownershipConfirmed) {
      setMessage('You must confirm ownership or usage rights before processing.')
      return
    }
    setBusy(true)
    try {
      const result = await window.reviewTool.processVideos({
        inputDir,
        outputDir,
        filePaths: videos.map((item) => item.path),
        ownershipConfirmed,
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
      })
      if (!result.ok) {
        setMessage(result.message || 'Batch processing failed.')
        return
      }
      const nextProcessed: ProcessedResult = {
        total: result.total || 0,
        success: result.success || 0,
        failed: result.failed || 0,
        outputs: result.outputs || [],
        errors: result.errors || [],
      }
      setProcessed(nextProcessed)
      setMessage(
        `Processed ${nextProcessed.success}/${nextProcessed.total}. Failed: ${nextProcessed.failed}. Output: ${outputDir}`,
      )
    } finally {
      setBusy(false)
    }
  }

  const onBatchRename = async () => {
    const targetDir = outputDir || inputDir
    if (!targetDir) {
      setMessage('Select a folder to rename videos.')
      return
    }
    setBusy(true)
    try {
      const result = await window.reviewTool.batchRenameVideos({
        targetDir,
        prefix: renamePrefix || 'clip',
        startNumber: renameStart,
      })
      if (!result.ok) {
        setMessage(result.message || 'Batch rename failed.')
        return
      }
      setMessage(`Renamed ${result.total || 0} videos in ${targetDir}.`)
      if (targetDir === inputDir) {
        await onImportVideos()
      }
    } finally {
      setBusy(false)
    }
  }

  const onGenerateCaption = async () => {
    if (!topic.trim()) {
      setMessage('Enter a topic to generate caption and hashtags.')
      return
    }
    setBusy(true)
    try {
      const result = await window.reviewTool.generateCaptionHashtags({
        topic,
        platform,
      })
      if (!result.ok) {
        setMessage(result.message || 'Caption generation failed.')
        return
      }
      setCaption(result.caption || '')
      setHashtags((result.hashtags || []).join(' '))
      setMessage('Caption and hashtags generated.')
    } finally {
      setBusy(false)
    }
  }

  const onExportVideos = async () => {
    if (!exportDir) {
      setMessage('Select an export folder first.')
      return
    }
    if (exportCandidates.length === 0) {
      setMessage('No videos available for export.')
      return
    }
    setBusy(true)
    try {
      const result = await window.reviewTool.exportVideos({
        filePaths: exportCandidates,
        exportDir,
        prefix: exportPrefix,
      })
      if (!result.ok) {
        setMessage(result.message || 'Export failed.')
        return
      }
      setMessage(`Exported ${result.success || 0}/${result.total || 0} videos to ${exportDir}.`)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="app-layout">
      <nav className="nav-sidebar">
        <h2>Creator Tool</h2>
        <div
          className={`nav-item ${activeTab === 'library' ? 'active' : ''}`}
          onClick={() => setActiveTab('library')}
        >
          📁 Library
        </div>
        <div
          className={`nav-item ${activeTab === 'downloader' ? 'active' : ''}`}
          onClick={() => setActiveTab('downloader')}
        >
          📥 Downloader
        </div>
        <div
          className={`nav-item ${activeTab === 'processor' ? 'active' : ''}`}
          onClick={() => setActiveTab('processor')}
        >
          🎬 Processor
        </div>
        <div
          className={`nav-item ${activeTab === 'tools' ? 'active' : ''}`}
          onClick={() => setActiveTab('tools')}
        >
          🛠️ Tools
        </div>

        <div style={{ marginTop: 'auto', padding: '24px', fontSize: '12px', color: '#64748b' }}>
          v1.0.0
        </div>
      </nav>

      <main className="main-content">
        <div className="container">
          <header style={{ marginBottom: '32px' }}>
            <h1>{activeTab.charAt(0).toUpperCase() + activeTab.slice(1)}</h1>
            <p className="subtitle">
              Manage and process your video content efficiently.
            </p>
          </header>

          {activeTab === 'library' && (
            <section className="card">
              <h2>Import Local Video Library</h2>
              <div className="row">
                <button onClick={() => pickFolder('Select video input folder', setInputDir)}>
                  Choose Input Folder
                </button>
                <input value={inputDir} readOnly placeholder="Input folder path" />
              </div>
              <button onClick={onImportVideos} disabled={busy}>
                Scan Library
              </button>
              <p className="hint">Imported videos: {importedCount}</p>
            </section>
          )}

          {activeTab === 'downloader' && (
            <>
              <section className="card tiktok-downloader">
                <h2>TikTok Bulk Downloader</h2>
                <p className="hint">Paste TikTok channel URL to fetch and download all videos.</p>
                <div className="row">
                  <input
                    value={tiktokChannelUrl}
                    onChange={(e) => setTiktokChannelUrl(e.target.value)}
                    placeholder="https://www.tiktok.com/@username"
                  />
                  <select
                    value={scrapeScrollRounds}
                    onChange={(e) => setScrapeScrollRounds(Number(e.target.value) || 10)}
                    title="So lan cuon toi da"
                  >
                    <option value={5}>5 rounds</option>
                    <option value={10}>10 rounds</option>
                    <option value={15}>15 rounds</option>
                    <option value={20}>20 rounds</option>
                    <option value={30}>30 rounds</option>
                  </select>
                  <button onClick={onScrapeChannel} disabled={busy || scraping}>
                    {scraping ? 'Scanning...' : 'Scan Channel'}
                  </button>
                </div>
                <p className="hint">
                  Scroll rounds cao hon se lay duoc nhieu video hon, nhung se lau hon.
                </p>

                {scrapedVideos.length > 0 && (
                  <div className="scraped-list-container">
                    <div className="row" style={{ justifyContent: 'space-between', marginBottom: '10px' }}>
                      <div className="row" style={{ gap: '10px' }}>
                        <button onClick={() => toggleCurrentPageScraped(true)}>Select Page</button>
                        <button onClick={() => toggleCurrentPageScraped(false)}>Clear Page</button>
                        <button onClick={() => toggleAllScraped(true)}>Select All</button>
                        <button onClick={() => toggleAllScraped(false)}>Deselect All</button>
                      </div>
                      <span>Selected: {scrapedVideos.filter((v) => v.selected).length}</span>
                    </div>
                    <div className="scraped-grid">
                      {pagedScrapedVideos.map((video) => (
                        <div
                          key={video.id}
                          className={`scraped-item ${video.selected ? 'selected' : ''}`}
                          onClick={() => toggleScrapedVideo(video.id)}
                        >
                          <img src={video.cover} alt={video.id} />
                          <div className="scraped-info">
                            <span>{video.views} views</span>
                          </div>
                          <input type="checkbox" checked={video.selected} readOnly />
                        </div>
                      ))}
                    </div>
                    <div className="pagination-bar">
                      <button
                        onClick={() => setScrapedPage((p) => Math.max(1, p - 1))}
                        disabled={pageSafe <= 1}
                      >
                        Prev
                      </button>
                      <span>
                        Page {pageSafe}/{totalScrapedPages} ({scrapedVideos.length} videos)
                      </span>
                      <button
                        onClick={() => setScrapedPage((p) => Math.min(totalScrapedPages, p + 1))}
                        disabled={pageSafe >= totalScrapedPages}
                      >
                        Next
                      </button>
                    </div>
                    <button
                      className="primary"
                      onClick={onDownloadScraped}
                      disabled={busy || downloadRunning}
                    >
                      {downloadRunning ? 'Downloading...' : 'Download Selected Videos'}
                    </button>
                  </div>
                )}
              </section>

              <section className="card">
                <h2>Direct URL Import</h2>
                <p className="hint">Enter specific video URLs manually.</p>
                <label>Video URLs (one per line)</label>
                <textarea
                  value={urlInputText}
                  onChange={(e) => setUrlInputText(e.target.value)}
                  placeholder="https://example.com/video-1&#10;https://example.com/video-2"
                />
                <div className="row">
                  <button onClick={() => pickFolder('Select folder for URL downloads', setUrlDownloadDir)}>
                    Choose Download Folder
                  </button>
                  <input
                    value={urlDownloadDir || inputDir}
                    onChange={(e) => setUrlDownloadDir(e.target.value)}
                    placeholder="Download folder (optional, auto default if empty)"
                  />
                </div>
                <button onClick={onImportFromUrl} disabled={busy || downloadRunning}>
                  {downloadRunning ? 'Downloading...' : 'Start Download'}
                </button>
                {downloadRunning && <p className="hint">Global Progress: {downloadProgress}%</p>}
                {downloadStatusText && <p className="hint">{downloadStatusText}</p>}
                {downloadErrorsText && (
                  <textarea readOnly value={downloadErrorsText} placeholder="Download errors" />
                )}
                {downloadLogsText && (
                  <textarea readOnly value={downloadLogsText} placeholder="yt-dlp logs" />
                )}
              </section>
            </>
          )}

          {activeTab === 'processor' && (
            <section className="card">
              <h2>Batch Video Processing (FFmpeg)</h2>
              <div className="row">
                <button onClick={() => pickFolder('Select output folder', setOutputDir)}>
                  Choose Output Folder
                </button>
                <input value={outputDir} readOnly placeholder="Processed output folder" />
              </div>

              <div className="grid">
                <div>
                  <label>Trim start (sec)</label>
                  <input
                    type="number"
                    min={0}
                    value={startSec}
                    onChange={(e) => setStartSec(Number(e.target.value) || 0)}
                  />
                </div>
                <div>
                  <label>Trim end (sec, 0=off)</label>
                  <input
                    type="number"
                    min={0}
                    value={endSec}
                    onChange={(e) => setEndSec(Number(e.target.value) || 0)}
                  />
                </div>
                <div>
                  <label>Width</label>
                  <input
                    type="number"
                    min={64}
                    value={targetWidth}
                    onChange={(e) => setTargetWidth(Number(e.target.value) || 1080)}
                  />
                </div>
                <div>
                  <label>Height</label>
                  <input
                    type="number"
                    min={64}
                    value={targetHeight}
                    onChange={(e) => setTargetHeight(Number(e.target.value) || 1920)}
                  />
                </div>
              </div>

              <div className="row">
                <input type="checkbox" checked={cropToFill} onChange={(e) => setCropToFill(e.target.checked)} />
                <span className="hint">Crop to fill</span>
              </div>
              <div className="row">
                <input
                  type="checkbox"
                  checked={addBlurBackground}
                  onChange={(e) => setAddBlurBackground(e.target.checked)}
                />
                <span className="hint">Blur background (for aspect ratio)</span>
              </div>

              <div className="grid">
                <div>
                  <label>Branding text</label>
                  <input
                    value={watermarkText}
                    onChange={(e) => setWatermarkText(e.target.value)}
                    placeholder="YourName"
                  />
                </div>
                <div>
                  <label>Position</label>
                  <select
                    value={watermarkPosition}
                    onChange={(e) => setWatermarkPosition(e.target.value as any)}
                  >
                    <option value="top-left">Top left</option>
                    <option value="top-right">Top right</option>
                    <option value="bottom-left">Bottom left</option>
                    <option value="bottom-right">Bottom right</option>
                    <option value="center">Center</option>
                  </select>
                </div>
                <div>
                  <label>Opacity (0.15 - 1)</label>
                  <input
                    type="number"
                    min={0.15}
                    max={1}
                    step={0.05}
                    value={watermarkOpacity}
                    onChange={(e) => setWatermarkOpacity(Number(e.target.value) || 0.8)}
                  />
                </div>
              </div>

              <div className="row">
                <button onClick={pickWatermarkFile}>Choose Watermark Logo</button>
                <input
                  value={watermarkImagePath}
                  onChange={(e) => setWatermarkImagePath(e.target.value)}
                  placeholder="Image path"
                />
              </div>

              <div className="row">
                <input
                  type="checkbox"
                  checked={ownershipConfirmed}
                  onChange={(e) => setOwnershipConfirmed(e.target.checked)}
                />
                <span className="hint">I confirm ownership of this content.</span>
              </div>

              <button onClick={onProcessVideos} disabled={busy}>
                Start Batch Process
              </button>
              <p className="hint">
                Done: {processedCount} | Failed: {processed.failed}
              </p>
              {processed.errors.length > 0 && (
                <textarea
                  readOnly
                  value={processed.errors.map((e) => `${e.inputPath} | ${e.message}`).join('\n')}
                />
              )}
            </section>
          )}

          {activeTab === 'tools' && (
            <>
              <section className="card">
                <h2>Batch Rename</h2>
                <div className="grid">
                  <div>
                    <label>Prefix</label>
                    <input value={renamePrefix} onChange={(e) => setRenamePrefix(e.target.value)} />
                  </div>
                  <div>
                    <label>Start From</label>
                    <input
                      type="number"
                      min={1}
                      value={renameStart}
                      onChange={(e) => setRenameStart(Number(e.target.value) || 1)}
                    />
                  </div>
                </div>
                <button onClick={onBatchRename} disabled={busy}>
                  Rename All
                </button>
              </section>

              <section className="card">
                <h2>Caption Generator</h2>
                <div className="grid">
                  <input
                    value={topic}
                    onChange={(e) => setTopic(e.target.value)}
                    placeholder="Topic..."
                  />
                  <select value={platform} onChange={(e) => setPlatform(e.target.value as any)}>
                    <option value="tiktok">TikTok</option>
                    <option value="youtube">Shorts</option>
                  </select>
                </div>
                <button onClick={onGenerateCaption} disabled={busy}>
                  Generate
                </button>
                <textarea value={caption} readOnly />
                <textarea value={hashtags} readOnly />
              </section>

              <section className="card">
                <h2>Export Files</h2>
                <div className="row">
                  <button onClick={() => pickFolder('Select export folder', setExportDir)}>
                    Choose Destination
                  </button>
                  <input value={exportDir} readOnly />
                </div>
                <button onClick={onExportVideos} disabled={busy}>
                  Export Now
                </button>
              </section>
            </>
          )}

          {message && <p className="message">{message}</p>}
        </div>
      </main>
    </div>
  )
}
