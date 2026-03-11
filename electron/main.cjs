const { app, BrowserWindow, ipcMain, dialog } = require('electron')
const path = require('path')
const dotenv = require('dotenv')
const {
  listVideos,
  downloadVideosFromUrls,
  startUrlDownloadJob,
  getDownloadJobStatus,
  processVideos,
  batchRename,
  exportVideos,
  generateCaptionHashtags,
  createUploadSchedule,
} = require('./services/creator.cjs')
const { scrapeTikTokChannel } = require('./services/tiktokService.cjs')

dotenv.config({ path: path.join(__dirname, '..', '.env') })
dotenv.config({ path: path.join(__dirname, '..', '.env.local') })

const isDev = !app.isPackaged

function createWindow() {
  const window = new BrowserWindow({
    width: 1200,
    height: 820,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  })

  if (isDev && process.env.VITE_DEV_SERVER_URL) {
    window.loadURL(process.env.VITE_DEV_SERVER_URL)
  } else {
    window.loadFile(path.join(__dirname, '..', 'dist', 'index.html'))
  }
}

ipcMain.handle('pick-folder', async (_event, title = 'Chon thu muc') => {
  const result = await dialog.showOpenDialog({
    properties: ['openDirectory', 'createDirectory'],
    title,
  })
  if (result.canceled || result.filePaths.length === 0) return { ok: false }
  return { ok: true, path: result.filePaths[0] }
})

ipcMain.handle('pick-file', async (_event, payload = {}) => {
  const { title = 'Chon file', filters = [] } = payload || {}
  const result = await dialog.showOpenDialog({
    properties: ['openFile'],
    title,
    filters,
  })
  if (result.canceled || result.filePaths.length === 0) return { ok: false }
  return { ok: true, path: result.filePaths[0] }
})

ipcMain.handle('scan-videos', async (_event, inputDir) => {
  try {
    const videos = await listVideos(inputDir)
    return { ok: true, videos }
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : 'Scan videos failed.' }
  }
})

ipcMain.handle('download-videos-from-urls', async (_event, payload) => {
  try {
    const result = await downloadVideosFromUrls(payload)
    return { ok: true, ...result }
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : 'Download failed.' }
  }
})

ipcMain.handle('start-url-download-job', async (_event, payload) => {
  try {
    const result = await startUrlDownloadJob(payload)
    return { ok: true, ...result }
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : 'Start download failed.' }
  }
})

ipcMain.handle('get-url-download-job-status', async (_event, payload) => {
  const result = getDownloadJobStatus(payload?.jobId || '')
  if (!result.ok) return result
  return result
})

ipcMain.handle('process-videos', async (_event, payload) => {
  try {
    const result = await processVideos(payload)
    return { ok: true, ...result }
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : 'Process failed.' }
  }
})

ipcMain.handle('batch-rename-videos', async (_event, payload) => {
  try {
    const result = await batchRename(payload)
    return { ok: true, ...result }
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : 'Batch rename failed.' }
  }
})

ipcMain.handle('export-videos', async (_event, payload) => {
  try {
    const result = await exportVideos(payload)
    return { ok: true, ...result }
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : 'Export failed.' }
  }
})

ipcMain.handle('generate-caption-hashtags', async (_event, payload) => {
  try {
    const resolved = { ...payload, apiKey: payload?.apiKey || process.env.OPENAI_API_KEY || '' }
    const result = await generateCaptionHashtags(resolved)
    return { ok: true, ...result }
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : 'Generate caption failed.' }
  }
})

ipcMain.handle('create-upload-schedule', async (_event, payload) => {
  try {
    const result = await createUploadSchedule(payload)
    return { ok: true, ...result }
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : 'Create schedule failed.' }
  }
})

ipcMain.handle('tiktok:scrape-channel', async (_event, payload) => {
  try {
    const channelUrl =
      typeof payload === 'string'
        ? payload
        : String(payload?.channelUrl || '')
    const options =
      typeof payload === 'object' && payload !== null
        ? { maxScrollRounds: payload.maxScrollRounds }
        : {}
    const result = await scrapeTikTokChannel(channelUrl, options)
    return result
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : 'Scrape failed.' }
  }
})

app.whenReady().then(() => {
  createWindow()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
