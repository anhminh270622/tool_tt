const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('reviewTool', {
  pickFolder: (title) => ipcRenderer.invoke('pick-folder', title),
  pickFile: (payload) => ipcRenderer.invoke('pick-file', payload),
  scanVideos: (inputDir) => ipcRenderer.invoke('scan-videos', inputDir),
  downloadVideosFromUrls: (payload) => ipcRenderer.invoke('download-videos-from-urls', payload),
  startUrlDownloadJob: (payload) => ipcRenderer.invoke('start-url-download-job', payload),
  getUrlDownloadJobStatus: (jobId) => ipcRenderer.invoke('get-url-download-job-status', { jobId }),
  processVideos: (payload) => ipcRenderer.invoke('process-videos', payload),
  batchRenameVideos: (payload) => ipcRenderer.invoke('batch-rename-videos', payload),
  exportVideos: (payload) => ipcRenderer.invoke('export-videos', payload),
  generateCaptionHashtags: (payload) => ipcRenderer.invoke('generate-caption-hashtags', payload),
  createUploadSchedule: (payload) => ipcRenderer.invoke('create-upload-schedule', payload),
  scrapeTikTokChannel: (payload) => ipcRenderer.invoke('tiktok:scrape-channel', payload),
})
