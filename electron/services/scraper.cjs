const puppeteer = require('puppeteer')
const axios = require('axios')
const fs = require('fs/promises')
const path = require('path')

function normalizeCurrency(text) {
  if (!text) return ''
  return text.replace(/\s+/g, ' ').trim()
}

function normalizeText(text) {
  if (!text) return ''
  return text.replace(/\s+/g, ' ').trim()
}

function mergeProductData(primary, fallback) {
  const a = primary || {}
  const b = fallback || {}
  return {
    name: a.name || b.name || '',
    price: a.price || b.price || '',
    rating: a.rating || b.rating || '',
    sold: a.sold || b.sold || '',
    description: a.description || b.description || '',
    images: Array.from(new Set([...(a.images || []), ...(b.images || [])])).slice(0, 10),
    reviews: (a.reviews && a.reviews.length ? a.reviews : b.reviews) || [],
    platform: a.platform || b.platform || 'generic',
  }
}

function parseShopeeIds(productUrl) {
  const url = String(productUrl || '')
  const itemPattern = /-i\.(\d+)\.(\d+)/i
  const productPattern = /\/product\/(\d+)\/(\d+)/i
  const itemMatch = url.match(itemPattern)
  if (itemMatch) {
    return { shopid: itemMatch[1], itemid: itemMatch[2] }
  }
  const productMatch = url.match(productPattern)
  if (productMatch) {
    return { shopid: productMatch[1], itemid: productMatch[2] }
  }
  return null
}

function parseShopeeTitleFromUrl(productUrl) {
  try {
    const decoded = decodeURIComponent(String(productUrl || ''))
    const match = decoded.match(/shopee\.vn\/(.+?)-i\.\d+\.\d+/i)
    if (!match || !match[1]) return ''
    return match[1].replace(/-/g, ' ').replace(/\s+/g, ' ').trim()
  } catch (_error) {
    return ''
  }
}

function isShopeeLandingData(raw) {
  if (!raw) return true
  const name = String(raw.name || '')
  const image = (raw.images || [])[0] || ''
  const hasDefaultTitle = /Shopee Việt Nam|Mua và Bán Trên Ứng Dụng Di Động/i.test(name)
  const hasDefaultImage = image.includes('deo.shopeemobile.com')
  const hasWeakData = !raw.price && !raw.rating && !raw.sold
  return hasWeakData && (hasDefaultTitle || hasDefaultImage)
}

function isShopeeDefaultImage(imageUrl) {
  return String(imageUrl || '').includes('deo.shopeemobile.com/shopee/shopee-pcmall-live-sg/assets/')
}

async function saveShopeeFallbackScreenshot(page, productUrl) {
  const ids = parseShopeeIds(productUrl)
  const outputRoot = path.join('D:\\', 'Review Product Generator', 'captures')
  await fs.mkdir(outputRoot, { recursive: true })
  const fileName = ids
    ? `shopee-${ids.shopid}-${ids.itemid}.jpg`
    : `shopee-${Date.now()}.jpg`
  const filePath = path.join(outputRoot, fileName)
  await page.screenshot({ path: filePath, fullPage: false, type: 'jpeg', quality: 85 })
  return `file://${filePath.replace(/\\/g, '/')}`
}

function formatShopeePrice(rawPrice) {
  const num = Number(rawPrice || 0)
  if (!Number.isFinite(num) || num <= 0) return ''
  const vnd = num >= 100000 ? num / 100000 : num
  return `${Math.round(vnd).toLocaleString('vi-VN')}đ`
}

function shopeeImageUrl(imageId) {
  if (!imageId) return ''
  return `https://down-vn.img.susercontent.com/file/${imageId}`
}

async function crawlWithShopeeApi(productUrl) {
  const ids = parseShopeeIds(productUrl)
  if (!ids) return null

  const headers = {
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
    Referer: 'https://shopee.vn/',
    Accept: 'application/json',
  }

  const itemResponse = await axios.get('https://shopee.vn/api/v4/item/get', {
    params: {
      itemid: ids.itemid,
      shopid: ids.shopid,
    },
    headers,
    timeout: 20000,
  })

  const item = itemResponse?.data?.data
  if (!item) return null

  let reviews = []
  try {
    const ratingResponse = await axios.get('https://shopee.vn/api/v2/item/get_ratings', {
      params: {
        itemid: ids.itemid,
        shopid: ids.shopid,
        offset: 0,
        limit: 6,
        type: 0,
      },
      headers,
      timeout: 20000,
    })
    reviews = (ratingResponse?.data?.data?.ratings || [])
      .map((rating) => normalizeText(rating?.comment))
      .filter(Boolean)
      .slice(0, 6)
  } catch (_error) {
    reviews = []
  }

  return {
    name: item.name || '',
    price: formatShopeePrice(item.price_min || item.price || 0),
    rating: item.item_rating?.rating_star ? String(item.item_rating.rating_star) : '',
    sold: item.historical_sold ? `${item.historical_sold}` : '',
    description: item.description || '',
    images: (item.images || []).map(shopeeImageUrl).filter(Boolean).slice(0, 10),
    reviews,
    platform: 'shopee',
  }
}

async function crawlWithGeneric(page) {
  return page.evaluate(() => {
    const textFrom = (selectors) => {
      for (const selector of selectors) {
        const value = document.querySelector(selector)?.textContent?.replace(/\s+/g, ' ').trim()
        if (value) return value
      }
      return ''
    }

    const parseJson = (raw) => {
      try {
        return JSON.parse(raw)
      } catch (_error) {
        return null
      }
    }

    const jsonCandidates = Array.from(
      document.querySelectorAll('script[type="application/ld+json"], script#__NEXT_DATA__, script'),
    )
      .map((el) => el.textContent || '')
      .filter((text) => text && text.length > 20)

    let productSchema = null
    for (const raw of jsonCandidates) {
      const parsed = parseJson(raw)
      if (!parsed) continue

      if (parsed['@type'] === 'Product') {
        productSchema = parsed
        break
      }

      if (Array.isArray(parsed['@graph'])) {
        const graphProduct = parsed['@graph'].find((item) => item?.['@type'] === 'Product')
        if (graphProduct) {
          productSchema = graphProduct
          break
        }
      }
    }

    const offers = productSchema?.offers || {}
    const aggregateRating = productSchema?.aggregateRating || {}

    const title =
      document.querySelector('meta[property="og:title"]')?.getAttribute('content') ||
      textFrom(['[data-sqe="name"]', '[data-e2e="pdp-title"]', 'h1']) ||
      productSchema?.name ||
      document.querySelector('h1')?.textContent ||
      document.title
    const ogPrice =
      document.querySelector('meta[property="product:price:amount"]')?.getAttribute('content') || ''
    const price =
      textFrom(['[data-sqe="price"]', '[data-e2e="pdp-price"]']) ||
      ogPrice ||
      String(offers?.price || '')
    const rating =
      textFrom(['[data-sqe="rating"]', '[data-e2e="pdp-rating"]']) ||
      String(aggregateRating?.ratingValue || '')
    const sold = textFrom(['[data-sqe="sold"]', '[data-e2e="pdp-sold-count"]'])
    const description =
      document.querySelector('meta[property="og:description"]')?.getAttribute('content') ||
      document.querySelector('meta[name="description"]')?.getAttribute('content') ||
      productSchema?.description ||
      ''
    const images = Array.from(
      document.querySelectorAll('meta[property="og:image"], meta[name="twitter:image"], img'),
    )
      .map((el) =>
        el.getAttribute('content') || el.getAttribute('src') || el.getAttribute('data-src') || '',
      )
      .filter(Boolean)
      .filter((src) => src.startsWith('http'))
      .slice(0, 12)
    const reviews = Array.from(
      document.querySelectorAll(
        '.shopee-product-rating__content, [data-hook="review-body"] span, [class*="review"]',
      ),
    )
      .map((el) => el.textContent?.replace(/\s+/g, ' ').trim() || '')
      .filter(Boolean)
      .slice(0, 6)

    const platform =
      location.hostname.includes('shopee.')
        ? 'shopee'
        : location.hostname.includes('amazon.')
          ? 'amazon'
          : location.hostname.includes('lazada.')
            ? 'lazada'
            : location.hostname.includes('tiki.')
              ? 'tiki'
              : location.hostname.includes('tiktok.')
                ? 'tiktok-shop'
                : 'generic'

    return {
      name: title || '',
      price: price || '',
      rating: rating || '',
      sold: sold || '',
      description: description || '',
      images: Array.from(new Set(images)).slice(0, 10),
      reviews,
      platform,
    }
  })
}

async function crawlWithAmazon(page) {
  await page.waitForSelector('#productTitle', { timeout: 8000 })
  return page.evaluate(() => {
    const getText = (selector) =>
      document.querySelector(selector)?.textContent?.replace(/\s+/g, ' ').trim() || ''

    const title = getText('#productTitle')
    const price = getText('.a-price .a-offscreen') || getText('#priceblock_ourprice')
    const rating = getText('[data-hook="rating-out-of-text"]') || getText('.a-icon-alt')
    const sold = getText('#social-proofing-faceout-title-tk_bought')
    const description = getText('#productDescription p') || getText('#feature-bullets')

    const images = Array.from(
      document.querySelectorAll('#altImages img, #imgTagWrapperId img, #landingImage'),
    )
      .map((el) => el.getAttribute('src') || el.getAttribute('data-old-hires') || '')
      .filter(Boolean)

    const reviews = Array.from(document.querySelectorAll('[data-hook="review-body"] span'))
      .map((el) => el.textContent?.replace(/\s+/g, ' ').trim() || '')
      .filter(Boolean)
      .slice(0, 6)

    return {
      name: title,
      price,
      rating,
      sold,
      description,
      images: Array.from(new Set(images)).slice(0, 8),
      reviews,
      platform: 'amazon',
    }
  })
}

async function crawlWithShopee(page) {
  await page.waitForSelector('body', { timeout: 8000 })
  return page.evaluate(() => {
    const textFrom = (selectors) => {
      for (const selector of selectors) {
        const value = document.querySelector(selector)?.textContent?.replace(/\s+/g, ' ').trim()
        if (value) return value
      }
      return ''
    }

    const title = textFrom([
      '[data-sqe="name"]',
      '.VCNVHn',
      'h1',
      '.qaNIZv',
      '.flex-auto',
    ])
    const price = textFrom(['[data-sqe="price"]', '.pqTWkA', '.IZPeQz', '.WTFwws'])
    const rating = textFrom(['[data-sqe="rating"]', '.shopee-product-rating__rating'])
    const sold = textFrom(['[data-sqe="sold"]', '.P3CdcB'])
    const description = textFrom(['[data-sqe="spec"]', '[data-sqe="detail"]', '.o3a6x9'])

    const images = Array.from(document.querySelectorAll('img'))
      .map((img) => img.getAttribute('src') || '')
      .filter((src) => src && src.startsWith('http'))
      .slice(0, 12)

    const reviews = Array.from(document.querySelectorAll('.shopee-product-rating__content'))
      .map((el) => el.textContent?.replace(/\s+/g, ' ').trim() || '')
      .filter(Boolean)
      .slice(0, 6)

    return {
      name: title,
      price,
      rating,
      sold,
      description,
      images: Array.from(new Set(images)).slice(0, 8),
      reviews,
      platform: 'shopee',
    }
  })
}

async function crawlWithLazada(page) {
  await page.waitForSelector('body', { timeout: 9000 })
  return page.evaluate(() => {
    const textFrom = (selectors) => {
      for (const selector of selectors) {
        const value = document.querySelector(selector)?.textContent?.replace(/\s+/g, ' ').trim()
        if (value) return value
      }
      return ''
    }

    const jsonLd = Array.from(document.querySelectorAll('script[type="application/ld+json"]'))
      .map((el) => el.textContent || '')
      .find((text) => text.includes('"Product"'))

    let productSchema = {}
    if (jsonLd) {
      try {
        productSchema = JSON.parse(jsonLd)
      } catch (_error) {
        productSchema = {}
      }
    }

    const offers = productSchema?.offers || {}
    const aggregateRating = productSchema?.aggregateRating || {}

    const title =
      textFrom(['.pdp-mod-product-badge-title', '.pdp-mod-product-badge-wrapper h1', 'h1']) ||
      productSchema?.name ||
      ''
    const price =
      textFrom(['.pdp-price_type_normal', '.pdp-price_color_orange', '.notranslate']) ||
      offers?.price ||
      ''
    const rating =
      textFrom(['.score-average', '.pdp-review-summary__link']) ||
      String(aggregateRating?.ratingValue || '')
    const sold = textFrom(['.pdp-product-sold', '.item-sold-count'])
    const description =
      textFrom(['.pdp-product-detail', '.pdp-product-desc', '.html-content']) ||
      productSchema?.description ||
      ''

    const imageCandidates = Array.from(
      document.querySelectorAll(
        '.next-slick-list img, .item-gallery__thumbnail img, .pdp-mod-common-image img, img',
      ),
    )
      .map((img) => img.getAttribute('src') || img.getAttribute('data-src') || '')
      .filter((src) => src && src.startsWith('http'))

    const reviewCandidates = Array.from(
      document.querySelectorAll('.item, .mod-reviews .content, .review-content-sl'),
    )
      .map((el) => el.textContent?.replace(/\s+/g, ' ').trim() || '')
      .filter(Boolean)
      .slice(0, 6)

    return {
      name: title,
      price,
      rating,
      sold,
      description,
      images: Array.from(new Set(imageCandidates)).slice(0, 8),
      reviews: reviewCandidates,
      platform: 'lazada',
    }
  })
}

async function crawlWithTiki(page) {
  await page.waitForSelector('body', { timeout: 9000 })
  return page.evaluate(() => {
    const textFrom = (selectors) => {
      for (const selector of selectors) {
        const value = document.querySelector(selector)?.textContent?.replace(/\s+/g, ' ').trim()
        if (value) return value
      }
      return ''
    }

    const jsonLd = Array.from(document.querySelectorAll('script[type="application/ld+json"]'))
      .map((el) => el.textContent || '')
      .find((text) => text.includes('"Product"'))

    let productSchema = {}
    if (jsonLd) {
      try {
        productSchema = JSON.parse(jsonLd)
      } catch (_error) {
        productSchema = {}
      }
    }

    const offers = productSchema?.offers || {}
    const aggregateRating = productSchema?.aggregateRating || {}
    const title = textFrom(['h1', '[data-view-id="pdp_product_title"]']) || productSchema?.name || ''
    const price =
      textFrom([
        '[data-view-id="pdp_product_price"]',
        '.product-price__current-price',
        '.styles__PriceText-sc',
      ]) || String(offers?.price || '')
    const rating =
      textFrom(['[data-view-id="pdp_product_rating"]', '.review-rating__summary']) ||
      String(aggregateRating?.ratingValue || '')
    const sold = textFrom(['.styles__StyledQuantitySold-sc', '[data-view-id="pdp_quantity_sold"]'])
    const description =
      textFrom(['[data-view-id="pdp_product_description"]', '.ToggleContent__View-sc']) ||
      productSchema?.description ||
      ''

    const imageCandidates = Array.from(
      document.querySelectorAll(
        '[data-view-id="pdp_main_view_photo"] img, .thumbnail-item img, .styles__StyledImg-sc, img',
      ),
    )
      .map((img) => img.getAttribute('src') || img.getAttribute('data-src') || '')
      .filter((src) => src && src.startsWith('http'))

    const reviewCandidates = Array.from(
      document.querySelectorAll('[data-view-id="pdp_review_item"] p, .review-comment-content, .review-item'),
    )
      .map((el) => el.textContent?.replace(/\s+/g, ' ').trim() || '')
      .filter(Boolean)
      .slice(0, 6)

    return {
      name: title,
      price,
      rating,
      sold,
      description,
      images: Array.from(new Set(imageCandidates)).slice(0, 8),
      reviews: reviewCandidates,
      platform: 'tiki',
    }
  })
}

async function crawlWithTikTokShop(page) {
  await page.waitForSelector('body', { timeout: 10000 })
  return page.evaluate(() => {
    const textFrom = (selectors) => {
      for (const selector of selectors) {
        const value = document.querySelector(selector)?.textContent?.replace(/\s+/g, ' ').trim()
        if (value) return value
      }
      return ''
    }

    const jsonLd = Array.from(document.querySelectorAll('script[type="application/ld+json"]'))
      .map((el) => el.textContent || '')
      .find((text) => text.includes('"Product"'))

    let productSchema = {}
    if (jsonLd) {
      try {
        productSchema = JSON.parse(jsonLd)
      } catch (_error) {
        productSchema = {}
      }
    }

    const offers = productSchema?.offers || {}
    const aggregateRating = productSchema?.aggregateRating || {}
    const title =
      textFrom([
        '[data-e2e="pdp-title"]',
        '[class*="product-title"]',
        '[class*="ProductTitle"]',
        'h1',
      ]) || productSchema?.name || ''
    const price =
      textFrom([
        '[data-e2e="pdp-price"]',
        '[class*="price"]',
        '[class*="Price"]',
      ]) || String(offers?.price || '')
    const rating =
      textFrom([
        '[data-e2e="pdp-rating"]',
        '[class*="rating"]',
        '[class*="Rating"]',
      ]) || String(aggregateRating?.ratingValue || '')
    const sold = textFrom([
      '[data-e2e="pdp-sold-count"]',
      '[class*="sold"]',
      '[class*="Sold"]',
    ])
    const description =
      textFrom([
        '[data-e2e="pdp-description"]',
        '[class*="description"]',
        '[class*="Description"]',
      ]) || productSchema?.description || ''

    const imageCandidates = Array.from(
      document.querySelectorAll(
        '[data-e2e="pdp-image"] img, [class*="image"] img, [class*="Image"] img, img',
      ),
    )
      .map((img) => img.getAttribute('src') || img.getAttribute('data-src') || '')
      .filter((src) => src && src.startsWith('http'))

    const reviewCandidates = Array.from(
      document.querySelectorAll(
        '[data-e2e="pdp-review-item"] [class*="content"], [class*="review"] [class*="content"], [class*="Review"] [class*="Content"]',
      ),
    )
      .map((el) => el.textContent?.replace(/\s+/g, ' ').trim() || '')
      .filter(Boolean)
      .slice(0, 6)

    return {
      name: title,
      price,
      rating,
      sold,
      description,
      images: Array.from(new Set(imageCandidates)).slice(0, 8),
      reviews: reviewCandidates,
      platform: 'tiktok-shop',
    }
  })
}

async function crawlProduct(productUrl) {
  if (!productUrl || !/^https?:\/\//i.test(productUrl)) {
    throw new Error('URL khong hop le. Vui long nhap link day du.')
  }

  const browser = await puppeteer.launch({
    headless: true,
    args: [
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-blink-features=AutomationControlled',
      '--lang=vi-VN,vi',
    ],
  })
  const page = await browser.newPage()
  await page.setUserAgent(
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  )
  await page.setExtraHTTPHeaders({
    'accept-language': 'vi-VN,vi;q=0.9,en-US;q=0.8,en;q=0.7',
  })
  await page.evaluateOnNewDocument(() => {
    Object.defineProperty(navigator, 'webdriver', {
      get: () => false,
    })
  })

  try {
    const isHeavyDynamicSite =
      productUrl.includes('shopee.') ||
      productUrl.includes('tiktok.') ||
      productUrl.includes('lazada.')

    await page.goto(productUrl, {
      waitUntil: isHeavyDynamicSite ? 'networkidle2' : 'domcontentloaded',
      timeout: 45000,
    })
    await new Promise((resolve) => setTimeout(resolve, isHeavyDynamicSite ? 3500 : 2000))

    let raw
    if (productUrl.includes('amazon.')) {
      raw = await crawlWithAmazon(page)
    } else if (productUrl.includes('shopee.')) {
      let shopeeApiRaw = null
      try {
        shopeeApiRaw = await crawlWithShopeeApi(productUrl)
      } catch (_error) {
        shopeeApiRaw = null
      }
      let shopeeRaw = await crawlWithShopee(page)
      let genericRaw = await crawlWithGeneric(page)
      raw = mergeProductData(mergeProductData(shopeeApiRaw, shopeeRaw), genericRaw)

      if (isShopeeLandingData(raw)) {
        const ids = parseShopeeIds(productUrl)
        if (ids) {
          const canonicalUrl = `https://shopee.vn/product/${ids.shopid}/${ids.itemid}`
          await page.goto(canonicalUrl, { waitUntil: 'networkidle2', timeout: 45000 })
          await new Promise((resolve) => setTimeout(resolve, 3000))
          shopeeRaw = await crawlWithShopee(page)
          genericRaw = await crawlWithGeneric(page)
          raw = mergeProductData(mergeProductData(shopeeApiRaw, shopeeRaw), genericRaw)
        }
      }

      if (isShopeeLandingData(raw)) {
        const fallbackName = parseShopeeTitleFromUrl(productUrl)
        let screenshotImage = ''
        try {
          screenshotImage = await saveShopeeFallbackScreenshot(page, productUrl)
        } catch (_error) {
          screenshotImage = ''
        }
        raw = {
          ...raw,
          name: fallbackName || raw.name,
          images: [
            ...new Set(
              [screenshotImage, ...(raw.images || []).filter((img) => !isShopeeDefaultImage(img))].filter(Boolean),
            ),
          ].slice(0, 8),
          crawlWarning:
            'Shopee dang chan crawl tren ket noi nay. Da fallback ten tu URL, ban co the sua Product Info thu cong.',
        }
      }
    } else if (productUrl.includes('lazada.')) {
      raw = await crawlWithLazada(page)
    } else if (productUrl.includes('tiki.')) {
      raw = await crawlWithTiki(page)
    } else if (productUrl.includes('tiktok.com') || productUrl.includes('tiktokshop.')) {
      raw = await crawlWithTikTokShop(page)
    } else {
      raw = await crawlWithGeneric(page)
    }

    return {
      ...raw,
      name: normalizeText(raw.name),
      price: normalizeCurrency(raw.price),
      rating: normalizeText(raw.rating),
      sold: normalizeText(raw.sold),
      description: normalizeText(raw.description),
      sourceUrl: productUrl,
      crawlWarning: raw.crawlWarning || '',
    }
  } finally {
    await browser.close()
  }
}

module.exports = {
  crawlProduct,
}
