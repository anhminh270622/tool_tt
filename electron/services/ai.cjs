const OpenAI = require('openai')

const STYLE_BANK = [
  'So sanh gia tri tren gia tien',
  'Unbox va cam nhan nhanh',
  'Review theo tinh huong su dung that',
  'Goc nhin nguoi moi bat dau',
  'Checklist uu nhuoc diem thang than',
  'Storytelling van de -> giai phap',
  'Ban than hoa nguoi mua kho tinh',
  'Review kieu chot don gap',
  'Review kieu chia se that long',
  'Review theo format 3 ly do nen mua',
  'Goc nhin tiet kiem chi phi',
  'Goc nhin nang cap trai nghiem',
  'Review cho hoc sinh/sinh vien',
  'Review cho dan van phong',
  'Review theo trend TikTok',
  'Review dang FAQ hoi dap',
  'Review kieu test nhanh 24h',
  'Review kieu top list',
  'Review huong dan phoi do/phoi combo',
  'Review kieu before vs after',
]

function pickStyles(count) {
  const normalized = Math.max(1, Math.min(20, Number(count) || 1))
  return STYLE_BANK.slice(0, normalized)
}

function fallbackContent(product, scriptsCount) {
  const title = product?.name || 'San pham'
  const price = product?.price || 'gia tot'
  const description = product?.description || 'de su dung'
  const templates = pickStyles(scriptsCount)
  const tiktokScripts = templates.map(
    (style) =>
      `STYLE: ${style}\nHOOK:\n${price} ma co ${title} on ap vay?\n\nCONTENT:\n${title} hop voi nguoi can ${description}. Minh thay diem manh la de dung, de len video ngan.\n\nCTA:\nLink minh de o bio, ban xem them nhe!`,
  )
  const youtubeScripts = templates.map(
    (style) =>
      `STYLE: ${style}\nMo dau: Hom nay minh review nhanh ${title}.\nNoi dung: San pham co muc gia ${price}, phu hop nhu cau dung co ban va tao content affiliate nhanh.\nKet: Neu ban muon minh de link tham khao ben duoi.`,
  )

  return {
    templates,
    tiktokScripts,
    youtubeScripts,
    tiktokCaption: `${title} dang sale ${price}.\n- Nen mua neu ban can hang gia/chien\n- Review nhanh gon, de chot don\nLink o bio.`,
    youtubeTitle: `${title} co dang mua khong? Review nhanh`,
    youtubeDescription: `${title} trong tam gia ${price}. ${description}. Link san pham o phan mo ta.`,
    article: `${title} la mot lua chon dang chu y neu ban dang tim san pham trong tam gia ${price}. ${description}. Day la noi dung mau de ban dang len TikTok/YouTube Affiliate nhanh hon.`,
  }
}

function buildPrompt(product, tone, styles) {
  return `
Ban la copywriter affiliate chuyen TikTok, YouTube va MMO.
Hay viet noi dung review tu data sau:
- Ten: ${product.name || 'N/A'}
- Gia: ${product.price || 'N/A'}
- Rating: ${product.rating || 'N/A'}
- Da ban: ${product.sold || 'N/A'}
- Mo ta: ${product.description || 'N/A'}
- Review mau: ${(product.reviews || []).join(' | ') || 'N/A'}
- Tone: ${tone}
- Danh sach style bat buoc: ${styles.join(' | ')}

Yeu cau:
1) Tao dung ${styles.length} script TikTok (15-25 giay), moi script gan voi 1 style trong danh sach.
2) Tao dung ${styles.length} script YouTube Shorts (20-35 giay), moi script cung style tuong ung.
3) Moi script phai de ro: STYLE, HOOK, CONTENT, CTA.
4) Tao 1 caption TikTok + hashtags.
5) Tao 1 title YouTube + description YouTube de dat affiliate link.
6) Tao 1 bai review ngan 120-180 tu.
7) Viet bang tieng Viet de chot don affiliate.
8) Tra ve JSON dung schema:
{
  "templates": ["style 1", "style 2"],
  "tiktok": {
    "scripts": ["..."],
    "caption": "...",
    "hashtags": ["#..."]
  },
  "youtube": {
    "scripts": ["..."],
    "title": "...",
    "description": "..."
  },
  "article": "..."
}
Khong them bat ky ky tu nao ngoai JSON.
`
}

async function generateReviewContent(payload) {
  const { product, apiKey, tone = 'thuyet phuc, gon, ban-hang', scriptsCount = 10 } = payload
  if (!product) {
    throw new Error('Thieu thong tin san pham.')
  }
  const styles = pickStyles(scriptsCount)

  if (!apiKey) {
    return fallbackContent(product, styles.length)
  }

  try {
    const client = new OpenAI({ apiKey })
    const completion = await client.responses.create({
      model: 'gpt-4.1-mini',
      input: buildPrompt(product, tone, styles),
      max_output_tokens: 4000,
    })
    const text = completion.output_text || ''
    const parsed = JSON.parse(text)
    const tiktokScripts = Array.isArray(parsed?.tiktok?.scripts) ? parsed.tiktok.scripts : []
    const youtubeScripts = Array.isArray(parsed?.youtube?.scripts) ? parsed.youtube.scripts : []
    const templates = Array.isArray(parsed?.templates) ? parsed.templates : styles
    const hashtags = Array.isArray(parsed?.tiktok?.hashtags) ? parsed.tiktok.hashtags.join(' ') : ''

    return {
      templates,
      tiktokScripts: tiktokScripts.slice(0, styles.length),
      youtubeScripts: youtubeScripts.slice(0, styles.length),
      tiktokCaption: [parsed?.tiktok?.caption || '', hashtags].filter(Boolean).join('\n'),
      youtubeTitle: parsed?.youtube?.title || '',
      youtubeDescription: parsed?.youtube?.description || '',
      article: parsed?.article || '',
    }
  } catch (_error) {
    return fallbackContent(product, styles.length)
  }
}

module.exports = {
  generateReviewContent,
}
