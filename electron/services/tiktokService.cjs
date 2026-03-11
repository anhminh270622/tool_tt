const puppeteer = require('puppeteer');

async function scrapeTikTokChannel(channelInput, options = {}) {
  const inputIsObject = typeof channelInput === 'object' && channelInput !== null;
  const rawChannelUrl = inputIsObject
    ? String(channelInput.channelUrl || '')
    : String(channelInput || '');
  const mergedOptions = inputIsObject ? { ...options, ...channelInput } : options;

  if (!rawChannelUrl.trim()) {
    return { ok: false, message: 'Channel URL is required.' };
  }

  // Sanitize URL: remove query parameters that might confuse navigation
  let url = rawChannelUrl.split('?')[0];
  if (!url.startsWith('http')) url = `https://${url}`;
  
  const parsedRounds = Number(mergedOptions?.maxScrollRounds || 10);
  const maxScrollRounds = Math.max(3, Math.min(40, parsedRounds));

  console.log(`Scraping TikTok channel: ${url} | maxScrollRounds=${maxScrollRounds}`);

  const browser = await puppeteer.launch({
    headless: "new",
    args: [
      '--no-sandbox', 
      '--disable-setuid-sandbox', 
      '--window-size=1920,1080',
      '--disable-blink-features=AutomationControlled'
    ],
  });

  const page = await browser.newPage();
  await page.setViewport({ width: 1920, height: 1080 });
  await page.setUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36');

  try {
    // Navigate with a slightly longer timeout
    await page.goto(url, { waitUntil: 'networkidle2', timeout: 90000 });

    // Wait for either video items OR a "no videos" message OR captcha
    console.log('Waiting for content to load...');
    await Promise.race([
      page.waitForSelector('div[data-e2e="user-post-item"]', { timeout: 15000 }),
      page.waitForSelector('p[data-e2e="user-no-posts"]', { timeout: 15000 }),
      page.waitForSelector('#captcha_container', { timeout: 15000 })
    ]).catch(err => console.log('Wait timeout or none found:', err.message));

    // Handle initial overlays
    const overlays = ['div[role="dialog"]', 'div[class*="DivGuestMode"]', 'div[class*="Modal"]'];
    for (const selector of overlays) {
       try {
         const exists = await page.$(selector);
         if (exists) {
           console.log(`Closing overlay: ${selector}`);
           // Try to click an "X" or "Close" button inside if possible, 
           // but often just clicking the body or escape works.
           await page.keyboard.press('Escape');
         }
       } catch (e) {}
    }

    let videos = [];
    let previousHeight = 0;

    // Scroll to load videos with configurable rounds.
    let noGrowthRounds = 0;
    for (let i = 0; i < maxScrollRounds; i++) { 
      const beforeCount = videos.length;
      // Extract current videos
      const currentBatch = await page.evaluate(() => {
        const items = Array.from(document.querySelectorAll('div[data-e2e="user-post-item"]'));
        return items.map(item => {
          const linkEl = item.querySelector('a');
          const imgEl = item.querySelector('img');
          const viewsEl = item.querySelector('strong[data-e2e="video-views"]');
          return {
            url: linkEl?.href,
            id: linkEl?.href?.split('/').pop()?.split('?')[0], // Clean ID from query params
            cover: imgEl?.src,
            views: viewsEl?.innerText,
          };
        });
      });

      videos = [...videos, ...currentBatch];
      
      // Remove duplicates by ID
      const seen = new Set();
      videos = videos.filter(v => {
        if (seen.has(v.id)) return false;
        seen.add(v.id);
        return true;
      });

      console.log(`Scrolled batch ${i+1}, found ${videos.length} unique videos so far.`);

      if (videos.length === beforeCount) {
        noGrowthRounds += 1;
      } else {
        noGrowthRounds = 0;
      }
      if (noGrowthRounds >= 2) break;

      const currentHeight = await page.evaluate('document.body.scrollHeight');
      if (currentHeight === previousHeight) break;
      previousHeight = currentHeight;
      await page.evaluate('window.scrollTo(0, document.body.scrollHeight)');
      await new Promise(r => setTimeout(r, 2500)); // Wait for lazy load
    }

    if (videos.length === 0) {
      // Check if blocked
      const isBlocked = await page.evaluate(() => document.body.innerText.includes('verify') || !!document.querySelector('#captcha_container'));
      if (isBlocked) {
        return { ok: false, message: 'TikTok blocked the request (Captcha/Verification required). Please try again later.' };
      }
    }

    return { ok: true, videos: videos.filter(v => v.url) };
  } catch (error) {
    console.error('TikTok Scrape Error:', error);
    return { ok: false, message: `Lỗi khi quét kênh: ${error.message}` };
  } finally {
    await browser.close();
  }
}

module.exports = {
  scrapeTikTokChannel,
};
