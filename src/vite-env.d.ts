/// <reference types="vite/client" />

type VideoItem = {
  name: string
  path: string
}

interface Window {
  reviewTool: {
    pickFolder: (title?: string) => Promise<{ ok: boolean; path?: string }>
    pickFile: (payload?: {
      title?: string
      filters?: Array<{ name: string; extensions: string[] }>
    }) => Promise<{ ok: boolean; path?: string }>
    scanVideos: (inputDir: string) => Promise<{ ok: boolean; videos?: VideoItem[]; message?: string }>
    downloadVideosFromUrls: (payload: {
      urls: string[]
      outputDir: string
    }) => Promise<{
      ok: boolean
      total?: number
      success?: number
      downloaded?: Array<{ url: string; ok: boolean; filePath?: string; message?: string }>
      message?: string
    }>
    startUrlDownloadJob: (payload: {
      urls: string[]
      outputDir: string
      ownershipConfirmed: boolean
    }) => Promise<{
      ok: boolean
      jobId?: string
      message?: string
    }>
    getUrlDownloadJobStatus: (jobId: string) => Promise<{
      ok: boolean
      message?: string
      job?: {
        id: string
        status: 'running' | 'completed' | 'completed_with_errors' | 'failed'
        outputDir: string
        total: number
        completed: number
        failed: number
        progress: number
        logs: string[]
        results: Array<{ ok: boolean; url: string; message?: string; filePaths?: string[] }>
        videos: VideoItem[]
        message: string
      }
    }>
    processVideos: (payload: {
      inputDir: string
      outputDir: string
      filePaths?: string[]
      ownershipConfirmed: boolean
      startSec?: number
      endSec?: number
      targetWidth?: number
      targetHeight?: number
      cropToFill?: boolean
      addBlurBackground?: boolean
      watermarkText?: string
      watermarkImagePath?: string
      watermarkPosition?: 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right' | 'center'
      watermarkOpacity?: number
    }) => Promise<{
      ok: boolean
      total?: number
      success?: number
      failed?: number
      outputs?: string[]
      errors?: Array<{ inputPath: string; message: string }>
      message?: string
    }>
    batchRenameVideos: (payload: {
      targetDir: string
      prefix?: string
      startNumber?: number
    }) => Promise<{
      ok: boolean
      total?: number
      renamed?: Array<{ from: string; to: string }>
      message?: string
    }>
    exportVideos: (payload: {
      filePaths: string[]
      exportDir: string
      prefix?: string
    }) => Promise<{
      ok: boolean
      total?: number
      success?: number
      exported?: Array<{ sourcePath: string; ok: boolean; outputPath?: string; message?: string }>
      message?: string
    }>
    generateCaptionHashtags: (payload: {
      topic: string
      platform: 'tiktok' | 'youtube'
      apiKey?: string
    }) => Promise<{
      ok: boolean
      caption?: string
      hashtags?: string[]
      message?: string
    }>
    createUploadSchedule: (payload: {
      outputDir: string
      platform?: 'tiktok' | 'youtube'
      startDateTime?: string
      intervalMinutes?: number
      items: Array<{ filePath: string; caption: string; hashtags: string[] }>
    }) => Promise<{
      ok: boolean
      filePath?: string
      total?: number
      message?: string
    }>
    scrapeTikTokChannel: (payload: {
      channelUrl: string
      maxScrollRounds?: number
    }) => Promise<{
      ok: boolean
      videos?: Array<{ url: string; id: string; cover?: string; views?: string }>
      message?: string
    }>
  }
}
