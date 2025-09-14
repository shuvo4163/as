import { NextRequest, NextResponse } from 'next/server'
import { execFile } from 'child_process'
import { promisify } from 'util'

const execFileAsync = promisify(execFile)

export async function POST(request: NextRequest) {
  try {
    const { url, platform } = await request.json()

    // Comprehensive input validation
    if (!url || typeof url !== 'string') {
      return NextResponse.json(
        { error: 'Invalid URL provided' },
        { status: 400 }
      )
    }

    // Validate URL format and allowed domains
    let parsedUrl: URL
    try {
      parsedUrl = new URL(url)
    } catch (error) {
      return NextResponse.json(
        { error: 'Invalid URL format' },
        { status: 400 }
      )
    }

    // Whitelist allowed domains for security
    const allowedDomains = [
      'youtube.com', 'www.youtube.com', 'youtu.be', 'm.youtube.com',
      'vimeo.com', 'www.vimeo.com',
      'dailymotion.com', 'www.dailymotion.com',
      'twitch.tv', 'www.twitch.tv',
      'soundcloud.com', 'www.soundcloud.com',
      'facebook.com', 'www.facebook.com', 'fb.watch',
      'instagram.com', 'www.instagram.com'
    ]
    
    if (!allowedDomains.includes(parsedUrl.hostname.toLowerCase())) {
      return NextResponse.json(
        { error: 'URL from unsupported domain' },
        { status: 400 }
      )
    }

    // Get video info using yt-dlp with client fallback strategy
    const ytDlpPath = 'yt-dlp' // Use system PATH
    
    // Try multiple clients to get best format availability
    let stdout: string = ''
    let clientUsed = ''
    
    // List of clients to try in order of preference for format availability
    const clients = [
      {
        name: 'ios',
        args: [
          '--dump-json', 
          '--no-playlist',
          '--extractor-args', 'youtube:player_client=ios',
          url
        ]
      },
      {
        name: 'android',
        args: [
          '--dump-json', 
          '--no-playlist',
          '--user-agent', 'com.google.android.youtube/19.09.37 (Linux; U; Android 11) gzip',
          '--extractor-args', 'youtube:player_client=android',
          url
        ]
      },
      {
        name: 'web',
        args: [
          '--dump-json', 
          '--no-playlist',
          '--user-agent', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
          '--extractor-args', 'youtube:player_client=web',
          url
        ]
      }
    ]
    
    let lastError: any
    for (const client of clients) {
      try {
        console.log(`Trying ${client.name} client for format extraction`)
        const result = await execFileAsync(ytDlpPath, client.args, { 
          timeout: 30000,
          maxBuffer: 1024 * 1024 * 50
        })
        stdout = result.stdout
        clientUsed = client.name
        console.log(`Successfully extracted formats using ${client.name} client`)
        break
      } catch (error: any) {
        console.log(`${client.name} client failed:`, error.message.substring(0, 200))
        lastError = error
        continue
      }
    }
    
    if (!stdout) {
      throw lastError || new Error('All extraction clients failed')
    }
    
    const videoData = JSON.parse(stdout.trim())
    
    // Extract available formats
    const availableFormats = []
    
    console.log(`Found ${videoData.formats?.length || 0} total formats using ${clientUsed} client`)
    
    // Get all video formats (including video-only for higher qualities) - be more inclusive
    const allVideoFormats = videoData.formats?.filter((f: { vcodec: string; height: number; protocol: string; url: string; format_note?: string }) => 
      f.vcodec !== 'none' && f.height && 
      f.protocol !== 'mhtml' && 
      f.url && // Ensure format has a valid URL
      !f.format_note?.includes('storyboard') // Exclude thumbnail formats
    ) || []
    
    console.log(`Found ${allVideoFormats.length} video formats with heights:`, 
      allVideoFormats.map(f => `${f.height}p (${f.format_id})`).join(', '))
    
    // Add common video qualities - check both combined and video-only formats
    const qualities = ['2160', '1440', '1080', '720', '480', '360']
    for (const height of qualities) {
      // First try to find a combined video+audio format
      let format = allVideoFormats.find((f: any) => 
        f.height === parseInt(height) && f.acodec !== 'none'
      )
      
      // If no combined format, use video-only format (yt-dlp will merge with audio automatically)
      if (!format) {
        format = allVideoFormats.find((f: any) => 
          f.height === parseInt(height) && f.vcodec !== 'none'
        )
      }
      
      if (format) {
        // For video-only formats, estimate size better or use "Unknown"
        let sizeEstimate = 'Unknown size'
        if (format.filesize) {
          sizeEstimate = `${Math.round(format.filesize / 1024 / 1024)} MB`
        } else if (format.tbr && videoData.duration) {
          // Rough estimate based on bitrate and duration
          const estimatedSizeMB = Math.round((format.tbr * videoData.duration) / (8 * 1024))
          sizeEstimate = `~${estimatedSizeMB} MB`
        }
        
        let qualityLabel = ''
        if (height === '2160') qualityLabel = '4K Ultra HD'
        else if (height === '1440') qualityLabel = '1440p QHD'  
        else if (height === '1080') qualityLabel = '1080p Full HD'
        else if (height === '720') qualityLabel = '720p HD'
        else qualityLabel = `${height}p`
        
        availableFormats.push({
          quality: qualityLabel,
          format: format.ext || 'mp4',
          size: sizeEstimate,
          formatId: format.format_id
        })
      }
    }
    
    // Add audio only option
    const audioFormat = videoData.formats?.find((f: any) => f.acodec !== 'none' && f.vcodec === 'none')
    if (audioFormat) {
      const audioSize = audioFormat.filesize ? 
        `${Math.round(audioFormat.filesize / 1024 / 1024)} MB` : 
        'Unknown size'
      
      availableFormats.push({
        quality: 'Audio Only',
        format: audioFormat.ext || 'm4a',
        size: audioSize,
        formatId: audioFormat.format_id
      })
    }
    
    // If no formats found, add fallback options
    if (availableFormats.length === 0) {
      console.log('No specific formats found, adding fallback options')
      availableFormats.push(
        { quality: '1080p Full HD', format: 'mp4', size: 'Unknown size', formatId: 'best[height<=1080]' },
        { quality: '720p HD', format: 'mp4', size: 'Unknown size', formatId: 'best[height<=720]' },
        { quality: '480p', format: 'mp4', size: 'Unknown size', formatId: 'best[height<=480]' },
        { quality: '360p', format: 'mp4', size: 'Unknown size', formatId: 'best[height<=360]' },
        { quality: 'Audio Only', format: 'mp3', size: 'Unknown size', formatId: 'bestaudio' }
      )
    } else {
      console.log(`Extracted ${availableFormats.length} quality options:`, 
        availableFormats.map(f => f.quality).join(', '))
    }

    const videoInfo = {
      title: videoData.title || 'Unknown Title',
      thumbnail: videoData.thumbnail || videoData.thumbnails?.[0]?.url || '',
      duration: videoData.duration ? 
        `${Math.floor(videoData.duration / 60)}:${String(videoData.duration % 60).padStart(2, '0')}` : 
        'Unknown',
      platform,
      formats: availableFormats,
      originalUrl: url
    }

    return NextResponse.json(videoInfo)
  } catch (error) {
    console.error('Video info extraction error:', error)
    
    // Provide specific error messages based on error type
    let errorMessage = 'Failed to extract video information. Please check the URL and try again.'
    let statusCode = 500
    
    if (error instanceof Error) {
      if (error.message.includes('timeout')) {
        errorMessage = 'Request timed out. The video might be too large or the service may be temporarily unavailable.'
        statusCode = 408
      } else if (error.message.includes('not available') || error.message.includes('private')) {
        errorMessage = 'Video is not available or is set to private.'
        statusCode = 404
      } else if (error.message.includes('region') || error.message.includes('geo')) {
        errorMessage = 'Video is not available in your region.'
        statusCode = 403
      } else if (error.message.includes('ENOTFOUND') || error.message.includes('network')) {
        errorMessage = 'Network error. Please check your internet connection and try again.'
        statusCode = 503
      } else if (error.message.includes('maxBuffer')) {
        errorMessage = 'Video metadata is too large to process.'
        statusCode = 413
      }
    }
    
    return NextResponse.json(
      { error: errorMessage },
      { status: statusCode }
    )
  }
}