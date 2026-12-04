import express from 'express';
import multer from 'multer';
import path from 'node:path';
import fs from 'node:fs';
import https from 'node:https';
import os from 'node:os';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', process.env.TRUST_PROXY || 'loopback');
const port = Number(process.env.PORT || 4173);
const maxUploadBytes = Number(process.env.MAX_UPLOAD_MB || 20) * 1024 * 1024;
const maxVideoUploadBytes = Number(process.env.MAX_VIDEO_UPLOAD_MB || 200) * 1024 * 1024;
const adminPassword = String(process.env.ADMIN_PASSWORD || '').trim();
const googleSheetsWebhookUrl = String(process.env.GOOGLE_SHEETS_WEBHOOK_URL || '').trim();
const googleSheetsSecret = String(process.env.GOOGLE_SHEETS_SECRET || '').trim();
const adminSessionCookieName = 'admin_session';
const adminCsrfCookieName = 'admin_csrf';
const adminSessionTtlMs = 24 * 60 * 60 * 1000;
const uploadDir = path.join(__dirname, 'uploads');
const mediaDir = path.join(__dirname, 'assets', 'media');
const adminImagesDir = path.join(__dirname, 'assets', 'admin');
const dataDir = path.join(__dirname, 'data');
const leadsCsvPath = path.join(dataDir, 'leads-excel.csv');
const siteConfigPath = path.join(dataDir, 'site-config.json');
const supportChatsPath = path.join(dataDir, 'support-chats.json');
const imageMimeExtensions = new Map([
  ['image/jpeg', '.jpg'],
  ['image/png', '.png'],
  ['image/webp', '.webp'],
  ['image/gif', '.gif'],
]);
const videoMimeExtensions = new Map([
  ['video/mp4', '.mp4'],
  ['video/quicktime', '.mov'],
  ['video/webm', '.webm'],
  ['video/x-m4v', '.m4v'],
  ['video/x-msvideo', '.avi'],
  ['video/x-matroska', '.mkv'],
]);
const documentMimeExtensions = new Map([['application/pdf', '.pdf']]);
const isProduction = ['production', 'prod'].includes(
  String(process.env.NODE_ENV || '').trim().toLowerCase()
);
const weakSecretValues = new Set(['', 'change-me', 'changeme', 'password', 'secret']);
const startupSecurityErrors = [];
const publicBaseUrl = String(process.env.PUBLIC_BASE_URL || '').trim().replace(/\/+$/, '');
let publicBaseHost = '';
if (publicBaseUrl) {
  try {
    publicBaseHost = new URL(publicBaseUrl).host.toLowerCase();
  } catch {
    startupSecurityErrors.push('PUBLIC_BASE_URL must be a valid absolute URL.');
  }
}
const allowedHosts = new Set(
  [
    ...String(process.env.ALLOWED_HOSTS || '')
      .split(',')
      .map((host) => host.trim().toLowerCase())
      .filter(Boolean),
    publicBaseHost,
  ].filter(Boolean)
);
const publicHtmlPages = new Set([
  'index.html',
  'privacy.html',
  'zamena-schetchikov-vody-moskva.html',
  'zamena-schetchikov-tepla-moskva.html',
  'remont-santehniki-moskva.html',
  'podklyuchenie-umnogo-doma-moskva.html',
  'zashchita-ot-protechki-moskva.html',
  'google1a0d7543623bd577.html',
  'yandex_239448592653bd0c.html',
]);
const publicRootFiles = new Set([
  'styles.css',
  'script.js',
  'app.js',
  'favicon.ico',
  'robots.txt',
  'sitemap.xml',
  'privacy-policy-personal-data.docx',
  'Политика_конфиденциальности_в_отношении_обработки_персональных.docx',
]);
const deniedStaticPrefixes = [
  '/data/',
  '/uploads/',
  '/node_modules/',
  '/scripts/',
  '/templates/',
  '/google-apps-script/',
  '/.git/',
  '/.github/',
  '/.vscode/',
];
const deniedStaticFiles = new Set([
  '/.env',
  '/.env.example',
  '/.gitignore',
  '/server.js',
  '/package.json',
  '/package-lock.json',
  '/README-DEPLOY.md',
  '/README-GITHUB-PAGES.md',
  '/README-GOOGLE-SHEETS.md',
  '/ORCHESTRATION.md',
]);
const loginAttempts = new Map();
const rateLimitBuckets = new Map();
const loginWindowMs = 15 * 60 * 1000;
const loginMaxAttempts = 7;
const leadWindowMs = 10 * 60 * 1000;
const leadMaxRequests = 20;
const supportChatWindowMs = 10 * 60 * 1000;
const supportChatMaxRequests = 60;
const fileLinkTtlMs = 1000 * 60 * 60 * 24 * 14;
const uploadBufferTtlMs = Number(process.env.UPLOAD_BUFFER_TTL_HOURS || 72) * 60 * 60 * 1000;
const uploadCleanupIntervalMs =
  Number(process.env.UPLOAD_CLEANUP_INTERVAL_HOURS || 6) * 60 * 60 * 1000;
const uploadBufferMaxBytes = Number(process.env.UPLOAD_BUFFER_MAX_MB || 512) * 1024 * 1024;
const uploadBufferTrimToBytes =
  Number(process.env.UPLOAD_BUFFER_TRIM_TO_MB || 384) * 1024 * 1024;
const leadsCsvMaxBytes = Number(process.env.LEADS_CSV_MAX_MB || 20) * 1024 * 1024;
const leadsCsvTrimToBytes = Number(process.env.LEADS_CSV_TRIM_TO_MB || 15) * 1024 * 1024;
const moscowTimeZone = 'Europe/Moscow';
const supportTelegramChatId = String(
  process.env.SUPPORT_TELEGRAM_CHAT_ID || process.env.TELEGRAM_CHAT_ID || ''
).trim();
const supportTelegramWebhookSecret = String(process.env.SUPPORT_TELEGRAM_WEBHOOK_SECRET || '').trim();
const supportTelegramSecretToken = String(process.env.SUPPORT_TELEGRAM_SECRET_TOKEN || '').trim();
const supportTelegramPolling = ['1', 'true', 'yes'].includes(
  String(process.env.SUPPORT_TELEGRAM_POLLING || '').trim().toLowerCase()
);
let supportTelegramUpdateOffset = 0;

function createEphemeralSecret(name) {
  if (isProduction) {
    startupSecurityErrors.push(`${name} must be a unique random value of at least 32 characters.`);
  } else {
    console.warn(`${name} is not configured. Using an ephemeral development-only secret.`);
  }
  return crypto.randomBytes(32).toString('hex');
}

function readStrongSecret(name) {
  const rawValue = String(process.env[name] || '').trim();
  const normalized = rawValue.toLowerCase();
  if (rawValue.length < 32 || weakSecretValues.has(normalized)) {
    return createEphemeralSecret(name);
  }
  return rawValue;
}

if (isProduction && (adminPassword.length < 12 || weakSecretValues.has(adminPassword.toLowerCase()))) {
  startupSecurityErrors.push('ADMIN_PASSWORD must be configured and at least 12 characters in production.');
}

const fileLinkSecret = readStrongSecret('FILE_LINK_SECRET');
const adminSessionSecret = readStrongSecret('ADMIN_SESSION_SECRET');

if (isProduction && !publicBaseUrl) {
  startupSecurityErrors.push('PUBLIC_BASE_URL must be configured in production.');
}

if (startupSecurityErrors.length) {
  throw new Error(`Unsafe production configuration:\n- ${startupSecurityErrors.join('\n- ')}`);
}

const defaultSiteConfig = {
  metaTitle: 'Облачный Мост - счетчики, сантехника и умный дом под ключ',
  metaDescription:
    'Облачный Мост: замена счетчиков воды и тепла, сантехнические работы, подключение SAURES и умного дома в Москве и Московской области. Выезд мастера, документы, гарантия.',
  slogan: 'Соединяя миры через технологии',
  region: 'Москва и Московская область',
  phoneDisplay: '+7 (495) 123-45-67',
  phoneRaw: '74951234567',
  email: 'info@oblachny-most.ru',
  workSchedule: 'Прием заявок - 24/7',
  inn: '744820342691',
  ogrnip: '325774600156430',
  heroTitle: 'Замена счетчиков, сантехнические работы и умный дом под ключ',
  heroText:
    'Работаем честно: приходим вовремя, фиксируем цену до начала работ, выдаем документы и не навязываем лишние услуги.',
  heroPrimaryCta: 'Оставить заявку',
  heroBadges: [
    'Бесплатный вызов мастера',
    'Круглосуточный прием заявок',
    'Гарантия на выполненные работы',
  ],
  sauresTitle: 'Партнерские решения SAURES',
  sauresText:
    'Подключаем облачную систему контроля счетчиков и датчиков. Подбираем оборудование для квартиры, частного дома и коммерческих объектов.',
  sauresLink: 'https://www.saures.ru/',
  videoEyebrow: 'Как Это Работает',
  videoTitle: 'Водосчетчики Wi-Fi, подключение и настройка',
  videoSrc: 'assets/media/setup-video.mp4',
  aboutEyebrow: 'Почему нам доверяют',
  aboutTitle: 'О компании',
  aboutText:
    'Приходим с нужным оборудованием и сменной обувью, работаем в комфортном для вас режиме и соблюдаем договоренности по времени. Наша задача - решить проблему с первого выезда.',
  advantages: [
    'Фиксированная цена от консультации до завершения работ',
    'Оперативный выезд и вежливые мастера',
    'Не предлагаем замену исправных счетчиков',
    'Индивидуальные скидки и льготы',
    'Бесплатная консультация и вызов мастера',
  ],
  services: [
    {
      title: 'Замена и установка счетчиков ГВС/ХВС',
      text: 'Аккуратный демонтаж и монтаж, проверка герметичности, ввод в эксплуатацию, документы.',
      image: 'assets/prices/price-1.jpg',
      url: 'zamena-schetchikov-vody-moskva.html',
    },
    {
      title: 'Замена и установка счетчиков тепла',
      text: 'Подберем решение под объект, выполним монтаж и передадим полный комплект документов.',
      image: 'assets/prices/price-2.jpg',
      url: 'zamena-schetchikov-tepla-moskva.html',
    },
    {
      title: 'Сантехнические работы',
      text: 'От мелкого ремонта до комплексной замены узлов, с гарантией и прозрачной сметой.',
      image: 'assets/prices/price-3.jpg',
      url: 'remont-santehniki-moskva.html',
    },
    {
      title: 'Домашняя и промышленная автоматизация',
      text: 'Интеграция датчиков и систем контроля, удаленный мониторинг, уведомления и аналитика.',
      image: 'assets/prices/price-4.jpg',
      url: 'podklyuchenie-umnogo-doma-moskva.html',
    },
    {
      title: 'Защита от протечки',
      text: 'Установка датчиков, контроллера и автоматического перекрытия воды при аварии.',
      image: 'assets/prices/price-4.jpg',
      url: 'zashchita-ot-protechki-moskva.html',
    },
  ],
  prices: [
    {
      service: 'Замена счетчика воды (1 шт.)',
      price: 'от 2 500 ₽',
      details: 'Работа + документы',
      image: 'assets/prices/price-1.jpg',
    },
    {
      service: 'Установка счетчика тепла',
      price: 'от 6 500 ₽',
      details: 'Подбор, монтаж, настройка',
      image: 'assets/prices/price-2.jpg',
    },
    {
      service: 'Сантехнический выезд',
      price: 'от 2 000 ₽',
      details: 'Диагностика и устранение неисправности',
      image: 'assets/prices/price-3.jpg',
    },
    {
      service: 'Подключение SAURES / умный дом',
      price: 'от 5 000 ₽',
      details: 'Интеграция и запуск',
      image: 'assets/prices/price-4.jpg',
    },
    {
      service: 'Защита от протечки',
      price: 'от 7 500 ₽',
      details: 'Датчики, контроллер, перекрытие воды',
      image: 'assets/prices/price-4.jpg',
    },
  ],
  steps: [
    {
      title: 'Заявка',
      text: 'Вы оставляете заявку на сайте или по телефону, уточняем задачу и удобное время.',
    },
    {
      title: 'Консультация и расчет',
      text: 'Согласовываем объем работ и фиксируем цену до выезда.',
    },
    {
      title: 'Выезд мастера',
      text: 'Выполняем монтаж и проверку системы аккуратно и в оговоренный срок.',
    },
    {
      title: 'Сдача работ',
      text: 'Передаем документы, гарантию и рекомендации по дальнейшей эксплуатации.',
    },
  ],
  reviews: [
    {
      quote:
        'Приехали в день обращения, все сделали аккуратно, по цене как договаривались. Документы выдали на месте.',
      author: 'Марина, Москва',
    },
    {
      quote:
        'Подключили систему контроля SAURES, теперь видно расход в приложении. Все объяснили простыми словами.',
      author: 'Игорь, Химки',
    },
    {
      quote:
        'Быстро устранили проблему с сантехникой и не пытались навязать лишние работы. Отличный сервис.',
      author: 'Наталья, Мытищи',
    },
  ],
  guarantees: [
    {
      title: 'Договор и чек',
      text: 'Перед началом работ фиксируем условия, после завершения выдаем чек и комплект документов.',
    },
    {
      title: 'Гарантия на работы',
      text: 'На выполненные работы действует гарантия. Все условия прозрачно указываются в документах.',
    },
    {
      title: 'Фиксация цены',
      text: 'Согласуем стоимость до старта, без неожиданных доплат в процессе.',
    },
    {
      title: 'Фото-отчет',
      text: 'По запросу отправляем фото ключевых этапов и итоговый результат для отчетности.',
    },
  ],
  cases: [
    {
      before: 'Течь на узле, счетчик установлен с перекосом и без нормального доступа.',
      after:
        'Пересобрали узел, выровняли установку, заменили крепления и сделали удобный доступ для обслуживания.',
      beforeImage: 'assets/prices/price-1.jpg',
      afterImage: 'assets/prices/price-1.jpg',
    },
    {
      before: 'Старый счетчик тепла без удаленного контроля, показания передавались вручную.',
      after: 'Установили современный прибор и настроили удаленный мониторинг с уведомлениями.',
      beforeImage: 'assets/prices/price-2.jpg',
      afterImage: 'assets/prices/price-2.jpg',
    },
    {
      before: 'Повторные засоры и нестабильное давление в системе.',
      after: 'Провели диагностику, локализовали проблему, заменили узел и стабилизировали подачу.',
      beforeImage: 'assets/prices/price-3.jpg',
      afterImage: 'assets/prices/price-3.jpg',
    },
  ],
  faq: [
    {
      question: 'Сколько стоит выезд мастера?',
      answer:
        'Консультация и выезд по Москве и области обсуждаются заранее. Финальную стоимость фиксируем до начала работ.',
    },
    {
      question: 'Какие документы вы выдаете после замены счетчиков?',
      answer: 'Передаем комплект актов и документы для дальнейшей передачи в управляющую компанию.',
    },
    {
      question: 'Можно ли отправить фото проблемы до выезда?',
      answer:
        'Да, в форме заявки можно прикрепить фото, видео или PDF. Это помогает быстрее подготовиться к выезду.',
    },
    {
      question: 'Работаете ли вы в выходные?',
      answer: 'Да, принимаем заявки ежедневно и подбираем удобное время визита мастера.',
    },
  ],
  guaranteesEyebrow: 'Надежность',
  guaranteesTitle: 'Гарантии и документы',
  casesEyebrow: 'Практика',
  casesTitle: 'Кейсы до/после',
  faqEyebrow: 'Частые вопросы',
  faqTitle: 'FAQ',
  calcEyebrow: 'Быстрая оценка',
  calcTitle: 'Калькулятор стоимости',
  calcServiceLabel: 'Услуга',
  calcObjectLabel: 'Тип объекта',
  calcUrgencyLabel: 'Срочность',
  calcResultLabel: 'Ориентировочная стоимость:',
  calcResultNote: 'Точная цена фиксируется после уточнения задачи и фото.',
  calcServiceWaterLabel: 'Замена счетчика воды',
  calcServiceHeatLabel: 'Установка счетчика тепла',
  calcServicePlumbingLabel: 'Сантехнические работы',
  calcServiceSmartLabel: 'Подключение SAURES / умный дом',
  calcServiceLeakLabel: 'Защита от протечки',
  calcObjectFlatLabel: 'Квартира',
  calcObjectHouseLabel: 'Частный дом',
  calcObjectOfficeLabel: 'Коммерческий объект',
  calcUrgencyNormalLabel: 'Планово (1-2 дня)',
  calcUrgencyFastLabel: 'Срочно (сегодня)',
  trustEyebrow: 'Доверие',
  trustTitle: 'Факты, подтверждающие качество',
  trustItems: [
    'Нас рекомендуют десятки управляющих компаний в Москве и Московской области',
    'Приходим с нужным оборудованием и сменной обувью',
    'Не навязываем услуг, не предлагаем замену исправных счетчиков',
    'Принимаем заявки круглосуточно, работаем без выходных',
  ],
  calcBaseWater: 2500,
  calcBaseHeat: 6500,
  calcBasePlumbing: 2000,
  calcBaseSmart: 5000,
  calcBaseLeak: 7500,
  calcObjectHouseMultiplier: 1.15,
  calcObjectOfficeMultiplier: 1.25,
  calcUrgencyFastMultiplier: 1.2,
  calcRangeMultiplier: 1.25,
};

if (!fs.existsSync(uploadDir)) {
  fs.mkdirSync(uploadDir, { recursive: true });
}
if (!fs.existsSync(mediaDir)) {
  fs.mkdirSync(mediaDir, { recursive: true });
}
if (!fs.existsSync(adminImagesDir)) {
  fs.mkdirSync(adminImagesDir, { recursive: true });
}
if (!fs.existsSync(dataDir)) {
  fs.mkdirSync(dataDir, { recursive: true });
}

function getSafeStoredExtension(file, mimeMaps) {
  const mime = String(file?.mimetype || '').toLowerCase();
  for (const map of mimeMaps) {
    if (map.has(mime)) return map.get(mime);
  }
  return '';
}

function createStoredFilename(file, mimeMaps) {
  const ext = getSafeStoredExtension(file, mimeMaps);
  const suffix = ext || '.bin';
  return `${Date.now()}-${crypto.randomUUID()}${suffix}`;
}

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, uploadDir),
  filename: (_req, file, cb) =>
    cb(null, createStoredFilename(file, [imageMimeExtensions, videoMimeExtensions, documentMimeExtensions])),
});

const upload = multer({
  storage,
  limits: { fileSize: maxUploadBytes },
  fileFilter: (_req, file, cb) => {
    const mime = String(file.mimetype || '').toLowerCase();
    const allowed =
      imageMimeExtensions.has(mime) ||
      videoMimeExtensions.has(mime) ||
      documentMimeExtensions.has(mime);

    if (!allowed) {
      cb(new Error('Разрешены только фото, видео или PDF.'));
      return;
    }

    cb(null, true);
  },
});

const mediaStorage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, mediaDir),
  filename: (_req, file, cb) => cb(null, createStoredFilename(file, [videoMimeExtensions])),
});

const mediaUpload = multer({
  storage: mediaStorage,
  limits: { fileSize: maxVideoUploadBytes },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    const allowedExt = ['.mp4', '.mov', '.webm', '.m4v', '.avi', '.mkv'];
    const mimeOk = videoMimeExtensions.has(String(file.mimetype || '').toLowerCase());
    const extOk = allowedExt.includes(ext);

    if (!mimeOk || !extOk) {
      cb(new Error('Разрешены только видеофайлы.'));
      return;
    }
    cb(null, true);
  },
});

const imageStorage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, adminImagesDir),
  filename: (_req, file, cb) => cb(null, createStoredFilename(file, [imageMimeExtensions])),
});

const imageUpload = multer({
  storage: imageStorage,
  limits: { fileSize: maxUploadBytes },
  fileFilter: (_req, file, cb) => {
    if (!imageMimeExtensions.has(String(file.mimetype || '').toLowerCase())) {
      cb(new Error('Разрешены только изображения.'));
      return;
    }
    cb(null, true);
  },
});

app.use(express.json());
app.use(express.urlencoded({ extended: false }));

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader(
    'Content-Security-Policy',
    [
      "default-src 'self'",
      "base-uri 'self'",
      "object-src 'none'",
      "frame-ancestors 'none'",
      "form-action 'self'",
      "connect-src 'self'",
      "img-src 'self' data: https:",
      "media-src 'self' blob:",
      "font-src 'self' data:",
      "script-src 'self' 'unsafe-inline'",
      "style-src 'self' 'unsafe-inline'",
    ].join('; ')
  );
  if (isProduction) {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  next();
});

function getRequestPathname(req) {
  try {
    return new URL(req.originalUrl || req.url || '/', 'http://local.test').pathname;
  } catch {
    return '/';
  }
}

function isLocalHostname(hostname) {
  return ['localhost', '127.0.0.1', '::1', '[::1]'].includes(String(hostname || '').toLowerCase());
}

function isAllowedHost(req) {
  const host = String(req.headers.host || '').trim().toLowerCase();
  if (!host) return true;
  const hostname = host.startsWith('[')
    ? host.slice(1, host.indexOf(']'))
    : host.split(':')[0];
  if (!isProduction && isLocalHostname(hostname)) return true;
  if (!allowedHosts.size) return !isProduction;
  return allowedHosts.has(host) || allowedHosts.has(hostname);
}

app.use((req, res, next) => {
  if (!isAllowedHost(req)) {
    return res.status(421).send('Unknown host.');
  }
  next();
});

function getClientIp(req) {
  return String(req.ip || req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown');
}

function cleanupMap(map, now = Date.now()) {
  for (const [key, value] of map.entries()) {
    if (value && typeof value.resetAt === 'number' && value.resetAt <= now) {
      map.delete(key);
    }
  }
}

function createRateLimit({ windowMs, maxRequests, message }) {
  return (req, res, next) => {
    const now = Date.now();
    cleanupMap(rateLimitBuckets, now);
    const ip = `${message}:${getClientIp(req)}`;
    const current = rateLimitBuckets.get(ip);

    if (!current || current.resetAt <= now) {
      rateLimitBuckets.set(ip, { count: 1, resetAt: now + windowMs });
      next();
      return;
    }

    current.count += 1;
    if (current.count > maxRequests) {
      res.status(429).json({ ok: false, message });
      return;
    }

    next();
  };
}

function normalizePhone(input) {
  let digits = String(input || '').replace(/\D/g, '');
  if (digits.startsWith('8')) digits = `7${digits.slice(1)}`;
  if (!digits.startsWith('7')) digits = `7${digits}`;
  if (!/^7\d{10}$/.test(digits)) return '';
  return `+${digits}`;
}

function isValidName(value) {
  return /^[A-Za-zА-Яа-яЁё][A-Za-zА-Яа-яЁё\s-]{1,48}$/.test(String(value || ''));
}

function isValidComment(value) {
  return /^[0-9A-Za-zА-Яа-яЁё\s.,!?():\-"]{1,500}$/.test(String(value || ''));
}

function createLeadId(date = new Date()) {
  const parts = getMoscowDateParts(date);
  const day = parts.day;
  const month = parts.month;
  const hours = parts.hours;
  const minutes = parts.minutes;
  const seconds = parts.seconds;
  return `OM-${day}${month}-${hours}${minutes}${seconds}`;
}

function getMoscowDateParts(date = new Date()) {
  const formatter = new Intl.DateTimeFormat('en-GB', {
    timeZone: moscowTimeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });

  const map = {};
  formatter.formatToParts(date).forEach((part) => {
    if (part.type !== 'literal') {
      map[part.type] = part.value;
    }
  });

  return {
    year: map.year || '0000',
    month: map.month || '00',
    day: map.day || '00',
    hours: map.hour || '00',
    minutes: map.minute || '00',
    seconds: map.second || '00',
  };
}

function escapeHtml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getLanIPv4() {
  const interfaces = os.networkInterfaces();
  for (const values of Object.values(interfaces)) {
    for (const info of values || []) {
      if (info && info.family === 'IPv4' && !info.internal) {
        return info.address;
      }
    }
  }
  return null;
}

function buildPublicBaseUrl(req) {
  if (publicBaseUrl) {
    return publicBaseUrl;
  }

  const host = String(req.get('host') || '');
  const protocol = req.protocol || 'http';
  const localHosts = ['localhost', '127.0.0.1', '::1'];
  const hostName = host.split(':')[0];

  if (localHosts.includes(hostName)) {
    const lanIp = getLanIPv4();
    if (lanIp) {
      const port = host.includes(':') ? host.split(':')[1] : '';
      return `${protocol}://${lanIp}${port ? `:${port}` : ''}`;
    }
  }

  return `${protocol}://${host}`;
}

function safeFilename(value) {
  const normalized = path.basename(String(value || ''));
  if (!normalized || normalized.includes('..')) return '';
  return normalized;
}

function signFileAccess(filename, expires) {
  return crypto
    .createHmac('sha256', fileLinkSecret)
    .update(`${filename}:${expires}`)
    .digest('hex');
}

function buildSignedFileUrl(req, storedFilename) {
  const filename = safeFilename(storedFilename);
  const expires = Date.now() + fileLinkTtlMs;
  const sig = signFileAccess(filename, expires);
  return `${buildPublicBaseUrl(req)}/uploads/${encodeURIComponent(filename)}?expires=${expires}&sig=${sig}`;
}

function cleanupUploadedFiles(files) {
  if (!Array.isArray(files)) return;

  files.forEach((file) => {
    const filePath = file?.path;
    if (!filePath || !filePath.startsWith(uploadDir)) return;

    fs.unlink(filePath, (error) => {
      if (error && error.code !== 'ENOENT') {
        console.error('Failed to remove uploaded temp file:', error);
      }
    });
  });
}

function cleanupExpiredUploadBuffer() {
  fs.readdir(uploadDir, { withFileTypes: true }, (readError, entries) => {
    if (readError) {
      if (readError.code !== 'ENOENT') {
        console.error('Failed to read upload buffer:', readError);
      }
      return;
    }

    const now = Date.now();
    entries
      .filter((entry) => entry.isFile())
      .forEach((entry) => {
        const absolutePath = path.join(uploadDir, entry.name);
        fs.stat(absolutePath, (statError, stats) => {
          if (statError) {
            if (statError.code !== 'ENOENT') {
              console.error('Failed to inspect upload buffer file:', statError);
            }
            return;
          }

          if (now - stats.mtimeMs < uploadBufferTtlMs) return;

          fs.unlink(absolutePath, (unlinkError) => {
            if (unlinkError && unlinkError.code !== 'ENOENT') {
              console.error('Failed to remove expired upload buffer file:', unlinkError);
            }
          });
        });
      });
  });
}

function enforceUploadBufferSizeLimit() {
  if (!Number.isFinite(uploadBufferMaxBytes) || uploadBufferMaxBytes <= 0) return;

  try {
    const entries = fs.readdirSync(uploadDir, { withFileTypes: true });
    const files = entries
      .filter((entry) => entry.isFile())
      .map((entry) => {
        const absolutePath = path.join(uploadDir, entry.name);
        const stats = fs.statSync(absolutePath);
        return {
          path: absolutePath,
          size: Number(stats.size || 0),
          mtimeMs: Number(stats.mtimeMs || 0),
        };
      });

    let totalBytes = files.reduce((sum, file) => sum + file.size, 0);
    if (totalBytes <= uploadBufferMaxBytes) return;

    const targetBytes =
      Number.isFinite(uploadBufferTrimToBytes) && uploadBufferTrimToBytes > 0
        ? Math.min(uploadBufferTrimToBytes, uploadBufferMaxBytes)
        : Math.floor(uploadBufferMaxBytes * 0.75);

    const sortedOldestFirst = files.slice().sort((a, b) => a.mtimeMs - b.mtimeMs);
    let removedCount = 0;
    sortedOldestFirst.forEach((file) => {
      if (totalBytes <= targetBytes) return;
      try {
        fs.unlinkSync(file.path);
        totalBytes -= file.size;
        removedCount += 1;
      } catch (error) {
        if (error && error.code !== 'ENOENT') {
          console.error('Failed to remove upload buffer file by size limit:', error);
        }
      }
    });

    if (removedCount > 0) {
      console.log(
        `Upload buffer was trimmed by size limit. Removed ${removedCount} files, current size: ${totalBytes} bytes.`
      );
    }
  } catch (error) {
    if (error && error.code !== 'ENOENT') {
      console.error('Failed to enforce upload buffer size limit:', error);
    }
  }
}

cleanupExpiredUploadBuffer();
enforceUploadBufferSizeLimit();
setInterval(cleanupExpiredUploadBuffer, uploadCleanupIntervalMs).unref();
setInterval(enforceUploadBufferSizeLimit, uploadCleanupIntervalMs).unref();

function isAllowedPublicFileRequest(filename, expires, sig) {
  const safeName = safeFilename(filename);
  const expiresAt = Number(expires || 0);
  if (!safeName || !expiresAt || expiresAt < Date.now()) {
    return false;
  }

  const expected = signFileAccess(safeName, expiresAt);
  try {
    return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(String(sig || '')));
  } catch {
    return false;
  }
}

function csvCell(value) {
  const normalized = String(value ?? '').replace(/\r?\n/g, ' ').trim();
  return `"${normalized.replace(/"/g, '""')}"`;
}

function ensureLeadsCsvFile() {
  if (fs.existsSync(leadsCsvPath)) {
    return;
  }

  const header = [
    'Дата',
    'Имя',
    'Телефон',
    'Услуга',
    'Комментарий',
    'Количество файлов',
    'Имена файлов',
    'Ссылки на файлы',
  ];

  const contents = `\uFEFF${header.map(csvCell).join(';')}\n`;
  fs.writeFileSync(leadsCsvPath, contents, 'utf8');
}

function enforceLeadsCsvSizeLimit() {
  if (!Number.isFinite(leadsCsvMaxBytes) || leadsCsvMaxBytes <= 0) return;
  if (!fs.existsSync(leadsCsvPath)) return;

  try {
    const stats = fs.statSync(leadsCsvPath);
    if (Number(stats.size || 0) <= leadsCsvMaxBytes) return;

    const targetBytes =
      Number.isFinite(leadsCsvTrimToBytes) && leadsCsvTrimToBytes > 0
        ? Math.min(leadsCsvTrimToBytes, leadsCsvMaxBytes)
        : Math.floor(leadsCsvMaxBytes * 0.75);

    const text = fs.readFileSync(leadsCsvPath, 'utf8');
    const lines = text.split('\n').filter((line) => line.length > 0);
    if (!lines.length) return;

    const header = lines[0];
    const rows = lines.slice(1);
    let selectedRows = [];
    let accumulatedBytes = Buffer.byteLength(`${header}\n`, 'utf8');

    for (let i = rows.length - 1; i >= 0; i -= 1) {
      const row = rows[i];
      const rowBytes = Buffer.byteLength(`${row}\n`, 'utf8');
      if (accumulatedBytes + rowBytes > targetBytes && selectedRows.length > 0) break;
      accumulatedBytes += rowBytes;
      selectedRows.push(row);
    }

    selectedRows = selectedRows.reverse();
    const trimmed = `${header}\n${selectedRows.join('\n')}${selectedRows.length ? '\n' : ''}`;
    fs.writeFileSync(leadsCsvPath, trimmed, 'utf8');
    console.log(
      `Local leads CSV was trimmed by size limit. Kept ${selectedRows.length} latest rows.`
    );
  } catch (error) {
    console.error('Failed to enforce leads CSV size limit:', error);
  }
}

function clampString(value, maxLength = 500) {
  return String(value || '').trim().slice(0, maxLength);
}

function sanitizeSimpleList(value, maxItems = 20, maxItemLength = 160) {
  return Array.isArray(value)
    ? value.map((item) => clampString(item, maxItemLength)).filter(Boolean).slice(0, maxItems)
    : [];
}

function sanitizePairList(value, maxItems = 20) {
  return Array.isArray(value)
    ? value
        .map((item) => ({
          title: clampString(item?.title, 160),
          text: clampString(item?.text, 600),
          image: clampString(item?.image, 300),
          url: clampString(item?.url, 300),
          price: clampString(item?.price, 80),
          details: clampString(item?.details, 300),
          pageHeroTitle: clampString(item?.pageHeroTitle, 220),
          pageHeroText: clampString(item?.pageHeroText, 700),
          pageTitle: clampString(item?.pageTitle, 220),
          pageText: clampString(item?.pageText, 1000),
          pageText2: clampString(item?.pageText2, 1000),
          serviceIncludesTitle: clampString(item?.serviceIncludesTitle, 220),
          serviceIncludesText: clampString(item?.serviceIncludesText, 700),
          serviceIncludes: sanitizeSimpleList(item?.serviceIncludes, 12, 220),
          serviceFaq: sanitizeServiceFaq(item?.serviceFaq, 12),
        }))
        .filter((item) => item.title && item.text)
        .slice(0, maxItems)
    : [];
}

function sanitizePrices(value, maxItems = 20) {
  return Array.isArray(value)
    ? value
        .map((item) => ({
          service: clampString(item?.service, 160),
          price: clampString(item?.price, 80),
          details: clampString(item?.details, 600),
          image: clampString(item?.image, 300),
        }))
        .filter((item) => item.service && item.price && item.details)
        .slice(0, maxItems)
    : [];
}

function sanitizeReviews(value, maxItems = 20) {
  return Array.isArray(value)
    ? value
        .map((item) => ({
          quote: clampString(item?.quote, 600),
          author: clampString(item?.author, 160),
        }))
        .filter((item) => item.quote && item.author)
        .slice(0, maxItems)
    : [];
}

function sanitizeFaq(value, maxItems = 20) {
  return Array.isArray(value)
    ? value
        .map((item) => ({
          question: clampString(item?.question, 200),
          answer: clampString(item?.answer, 800),
        }))
        .filter((item) => item.question && item.answer)
        .slice(0, maxItems)
    : [];
}

function sanitizeServiceFaq(value, maxItems = 12) {
  return Array.isArray(value)
    ? value
        .map((item) => ({
          question: clampString(item?.question, 200),
          answer: clampString(item?.answer, 800),
        }))
        .filter((item) => item.question && item.answer)
        .slice(0, maxItems)
    : [];
}

function sanitizeCases(value, maxItems = 20) {
  return Array.isArray(value)
    ? value
        .map((item) => ({
          before: clampString(item?.before, 800),
          after: clampString(item?.after, 800),
          image: clampString(item?.image, 300),
          beforeImage: clampString(item?.beforeImage || item?.image, 300),
          afterImage: clampString(item?.afterImage || item?.image, 300),
        }))
        .filter((item) => item.before && item.after)
        .slice(0, maxItems)
    : [];
}

function sanitizeNumber(value, fallback, min = 0, max = 1000000) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return fallback;
  return Math.min(max, Math.max(min, numeric));
}

function mergeMissingDefaults(items, defaults, key) {
  const current = Array.isArray(items) ? items.slice() : [];
  const getKeys = (item) =>
    [item?.[key], item?.title, item?.service]
      .map((value) => String(value || '').trim())
      .filter(Boolean);

  defaults.forEach((item) => {
    const defaultKeys = getKeys(item);
    const existingIndex = current.findIndex((currentItem) => {
      const currentKeys = getKeys(currentItem);
      return defaultKeys.some((defaultKey) => currentKeys.includes(defaultKey));
    });

    if (existingIndex >= 0) {
      current[existingIndex] = {
        ...item,
        ...current[existingIndex],
      };
      return;
    }

    if (defaultKeys.length) {
      current.push(item);
    }
  });

  const seen = new Set();
  return current.filter((item) => {
    const itemKeys = getKeys(item);
    if (itemKeys.some((itemKey) => seen.has(itemKey))) return false;
    itemKeys.forEach((itemKey) => seen.add(itemKey));
    return true;
  });
}

function sanitizeSiteConfig(config) {
  const source = config && typeof config === 'object' ? config : {};

  return {
    metaTitle: clampString(source.metaTitle, 200) || defaultSiteConfig.metaTitle,
    metaDescription: clampString(source.metaDescription, 400) || defaultSiteConfig.metaDescription,
    slogan: clampString(source.slogan, 160) || defaultSiteConfig.slogan,
    region: clampString(source.region, 160) || defaultSiteConfig.region,
    phoneDisplay: clampString(source.phoneDisplay, 60) || defaultSiteConfig.phoneDisplay,
    phoneRaw: String(source.phoneRaw || '').replace(/\D/g, '').slice(0, 20) || defaultSiteConfig.phoneRaw,
    email: clampString(source.email, 160) || defaultSiteConfig.email,
    workSchedule: clampString(source.workSchedule, 160) || defaultSiteConfig.workSchedule,
    inn: clampString(source.inn, 40) || defaultSiteConfig.inn,
    ogrnip: clampString(source.ogrnip, 40) || defaultSiteConfig.ogrnip,
    heroTitle: clampString(source.heroTitle, 220) || defaultSiteConfig.heroTitle,
    heroText: clampString(source.heroText, 700) || defaultSiteConfig.heroText,
    heroPrimaryCta: clampString(source.heroPrimaryCta, 80) || defaultSiteConfig.heroPrimaryCta,
    heroBadges: sanitizeSimpleList(source.heroBadges, 10, 160),
    sauresTitle: clampString(source.sauresTitle, 160) || defaultSiteConfig.sauresTitle,
    sauresText: clampString(source.sauresText, 700) || defaultSiteConfig.sauresText,
    sauresLink: clampString(source.sauresLink, 300) || defaultSiteConfig.sauresLink,
    videoEyebrow: clampString(source.videoEyebrow, 80) || defaultSiteConfig.videoEyebrow,
    videoTitle: clampString(source.videoTitle, 160) || defaultSiteConfig.videoTitle,
    videoSrc: clampString(source.videoSrc, 300) || defaultSiteConfig.videoSrc,
    aboutEyebrow: clampString(source.aboutEyebrow, 80) || defaultSiteConfig.aboutEyebrow,
    aboutTitle: clampString(source.aboutTitle, 180) || defaultSiteConfig.aboutTitle,
    aboutText: clampString(source.aboutText, 900) || defaultSiteConfig.aboutText,
    advantages: sanitizeSimpleList(source.advantages, 10, 220),
    services: sanitizePairList(
      mergeMissingDefaults(source.services, defaultSiteConfig.services, 'url'),
      12
    ),
    prices: sanitizePrices(
      mergeMissingDefaults(source.prices, defaultSiteConfig.prices, 'service'),
      20
    ),
    steps: sanitizePairList(source.steps, 12),
    reviews: sanitizeReviews(source.reviews, 20),
    guarantees: sanitizePairList(source.guarantees, 12),
    cases: sanitizeCases(source.cases, 12),
    faq: sanitizeFaq(source.faq, 20),
    guaranteesEyebrow: clampString(source.guaranteesEyebrow, 80) || defaultSiteConfig.guaranteesEyebrow,
    guaranteesTitle: clampString(source.guaranteesTitle, 180) || defaultSiteConfig.guaranteesTitle,
    casesEyebrow: clampString(source.casesEyebrow, 80) || defaultSiteConfig.casesEyebrow,
    casesTitle: clampString(source.casesTitle, 180) || defaultSiteConfig.casesTitle,
    faqEyebrow: clampString(source.faqEyebrow, 80) || defaultSiteConfig.faqEyebrow,
    faqTitle: clampString(source.faqTitle, 180) || defaultSiteConfig.faqTitle,
    calcEyebrow: clampString(source.calcEyebrow, 80) || defaultSiteConfig.calcEyebrow,
    calcTitle: clampString(source.calcTitle, 180) || defaultSiteConfig.calcTitle,
    calcServiceLabel: clampString(source.calcServiceLabel, 80) || defaultSiteConfig.calcServiceLabel,
    calcObjectLabel: clampString(source.calcObjectLabel, 80) || defaultSiteConfig.calcObjectLabel,
    calcUrgencyLabel: clampString(source.calcUrgencyLabel, 80) || defaultSiteConfig.calcUrgencyLabel,
    calcResultLabel: clampString(source.calcResultLabel, 120) || defaultSiteConfig.calcResultLabel,
    calcResultNote: clampString(source.calcResultNote, 400) || defaultSiteConfig.calcResultNote,
    calcServiceWaterLabel:
      clampString(source.calcServiceWaterLabel, 120) || defaultSiteConfig.calcServiceWaterLabel,
    calcServiceHeatLabel:
      clampString(source.calcServiceHeatLabel, 120) || defaultSiteConfig.calcServiceHeatLabel,
    calcServicePlumbingLabel:
      clampString(source.calcServicePlumbingLabel, 120) || defaultSiteConfig.calcServicePlumbingLabel,
    calcServiceSmartLabel:
      clampString(source.calcServiceSmartLabel, 120) || defaultSiteConfig.calcServiceSmartLabel,
    calcServiceLeakLabel:
      clampString(source.calcServiceLeakLabel, 120) || defaultSiteConfig.calcServiceLeakLabel,
    calcObjectFlatLabel:
      clampString(source.calcObjectFlatLabel, 120) || defaultSiteConfig.calcObjectFlatLabel,
    calcObjectHouseLabel:
      clampString(source.calcObjectHouseLabel, 120) || defaultSiteConfig.calcObjectHouseLabel,
    calcObjectOfficeLabel:
      clampString(source.calcObjectOfficeLabel, 120) || defaultSiteConfig.calcObjectOfficeLabel,
    calcUrgencyNormalLabel:
      clampString(source.calcUrgencyNormalLabel, 120) || defaultSiteConfig.calcUrgencyNormalLabel,
    calcUrgencyFastLabel:
      clampString(source.calcUrgencyFastLabel, 120) || defaultSiteConfig.calcUrgencyFastLabel,
    trustEyebrow: clampString(source.trustEyebrow, 80) || defaultSiteConfig.trustEyebrow,
    trustTitle: clampString(source.trustTitle, 180) || defaultSiteConfig.trustTitle,
    trustItems: sanitizeSimpleList(
      source.trustItems ||
        (Array.isArray(source.trustStats)
          ? source.trustStats.map((item) => String(item?.label ?? item?.text ?? '').trim())
          : []),
      8,
      260
    ),
    calcBaseWater: sanitizeNumber(source.calcBaseWater, defaultSiteConfig.calcBaseWater, 500, 100000),
    calcBaseHeat: sanitizeNumber(source.calcBaseHeat, defaultSiteConfig.calcBaseHeat, 500, 100000),
    calcBasePlumbing: sanitizeNumber(
      source.calcBasePlumbing,
      defaultSiteConfig.calcBasePlumbing,
      500,
      100000
    ),
    calcBaseSmart: sanitizeNumber(source.calcBaseSmart, defaultSiteConfig.calcBaseSmart, 500, 100000),
    calcBaseLeak: sanitizeNumber(source.calcBaseLeak, defaultSiteConfig.calcBaseLeak, 500, 100000),
    calcObjectHouseMultiplier: sanitizeNumber(
      source.calcObjectHouseMultiplier,
      defaultSiteConfig.calcObjectHouseMultiplier,
      1,
      3
    ),
    calcObjectOfficeMultiplier: sanitizeNumber(
      source.calcObjectOfficeMultiplier,
      defaultSiteConfig.calcObjectOfficeMultiplier,
      1,
      3
    ),
    calcUrgencyFastMultiplier: sanitizeNumber(
      source.calcUrgencyFastMultiplier,
      defaultSiteConfig.calcUrgencyFastMultiplier,
      1,
      3
    ),
    calcRangeMultiplier: sanitizeNumber(
      source.calcRangeMultiplier,
      defaultSiteConfig.calcRangeMultiplier,
      1.05,
      3
    ),
  };
}

function loadSiteConfig() {
  try {
    if (!fs.existsSync(siteConfigPath)) {
      return defaultSiteConfig;
    }

    const raw = fs.readFileSync(siteConfigPath, 'utf8');
    const parsed = JSON.parse(raw);
    return sanitizeSiteConfig({
      ...defaultSiteConfig,
      ...parsed,
    });
  } catch (error) {
    console.error('Failed to load site config:', error);
    return defaultSiteConfig;
  }
}

function saveSiteConfig(config) {
  const merged = sanitizeSiteConfig({
    ...defaultSiteConfig,
    ...config,
  });

  fs.writeFileSync(siteConfigPath, `${JSON.stringify(merged, null, 2)}\n`, 'utf8');
  return merged;
}

async function saveLeadToExcelFile({ name, phone, comment, service, files }) {
  ensureLeadsCsvFile();

  const createdAt = new Date().toLocaleString('ru-RU', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });

  const fileNames = Array.isArray(files) ? files.map((file) => file.name).join(' | ') : '';
  const fileUrls = Array.isArray(files) ? files.map((file) => file.url).join(' | ') : '';

  const row = [
    createdAt,
    name,
    phone,
    service || 'Не выбрана',
    comment,
    Array.isArray(files) ? String(files.length) : '0',
    fileNames,
    fileUrls,
  ];

  fs.appendFileSync(leadsCsvPath, `${row.map(csvCell).join(';')}\n`, 'utf8');
  enforceLeadsCsvSizeLimit();

  return {
    created: true,
    file: path.relative(__dirname, leadsCsvPath),
  };
}

async function sendLeadToGoogleSheets({ leadId, createdAtIso, name, phone, comment, service, files }) {
  if (!googleSheetsWebhookUrl) {
    return { created: false, reason: 'google_sheets_not_configured' };
  }

  const createdAtDate = new Date(createdAtIso);
  const dateText = createdAtDate.toLocaleDateString('ru-RU', { timeZone: moscowTimeZone });
  const timeText = createdAtDate.toLocaleTimeString('ru-RU', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    timeZone: moscowTimeZone,
  });
  const filesText = Array.isArray(files)
    ? files.map((file) => `${file.name}: ${file.url}`).join(' | ')
    : '';

  const response = await fetch(googleSheetsWebhookUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      secret: googleSheetsSecret,
      leadId,
      createdAt: createdAtIso,
      date: dateText,
      time: timeText,
      name,
      phone,
      service: service || 'Не выбрана',
      comment,
      filesCount: Array.isArray(files) ? files.length : 0,
      files,
      filesText,
      source: 'Сайт',
      status: 'Новая',
      manager: '',
      managerComment: '',
      updatedAt: createdAtIso,
    }),
  });

  if (!response.ok) {
    const body = await response.text();
    throw new Error(`Google Sheets webhook error: ${response.status} ${body}`);
  }

  let payload = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }

  if (payload && payload.ok === false) {
    throw new Error(`Google Sheets webhook error: ${payload.message || 'unknown_error'}`);
  }

  return {
    created: true,
    status: response.status,
    response: payload,
  };
}

function getDeliveredFilesFromGoogleSheetsResult(result, fallbackFiles) {
  const driveFiles = result?.response?.driveFiles;
  if (!Array.isArray(driveFiles) || driveFiles.length === 0) {
    return fallbackFiles;
  }

  return driveFiles
    .map((file) => ({
      name: String(file?.name || '').trim(),
      url: String(file?.url || '').trim(),
    }))
    .filter((file) => file.name && file.url);
}

function parseCookies(req) {
  const header = String(req.headers.cookie || '');
  const cookies = {};
  header.split(';').forEach((part) => {
    const [rawKey, ...rest] = part.trim().split('=');
    if (!rawKey) return;
    try {
      cookies[rawKey] = decodeURIComponent(rest.join('=') || '');
    } catch {
      cookies[rawKey] = '';
    }
  });
  return cookies;
}

function signAdminSession(expiresAt) {
  return crypto
    .createHmac('sha256', adminSessionSecret)
    .update(String(expiresAt))
    .digest('hex');
}

function signAdminCsrf(nonce) {
  return crypto.createHmac('sha256', adminSessionSecret).update(String(nonce)).digest('hex');
}

function createAdminSessionCookieValue(now = Date.now()) {
  const expiresAt = now + adminSessionTtlMs;
  return `${expiresAt}.${signAdminSession(expiresAt)}`;
}

function createAdminCsrfCookieValue() {
  const nonce = crypto.randomBytes(24).toString('hex');
  return `${nonce}.${signAdminCsrf(nonce)}`;
}

function getAdminCookieAttrs(req) {
  const attrs = ['Path=/', 'HttpOnly', 'SameSite=Strict'];
  if (req?.secure || String(req?.headers?.['x-forwarded-proto'] || '').split(',')[0] === 'https') {
    attrs.push('Secure');
  }
  return attrs.join('; ');
}

function getAdminCsrfCookieAttrs(req) {
  const attrs = ['Path=/', 'SameSite=Strict'];
  if (req?.secure || String(req?.headers?.['x-forwarded-proto'] || '').split(',')[0] === 'https') {
    attrs.push('Secure');
  }
  return attrs.join('; ');
}

function isValidAdminSessionCookie(value, now = Date.now()) {
  const [rawExpiresAt, signature] = String(value || '').split('.');
  const expiresAt = Number(rawExpiresAt);

  if (!Number.isFinite(expiresAt) || expiresAt <= now || !signature) {
    return false;
  }

  const expectedSignature = signAdminSession(expiresAt);
  const actualBuffer = Buffer.from(signature, 'hex');
  const expectedBuffer = Buffer.from(expectedSignature, 'hex');

  return (
    actualBuffer.length === expectedBuffer.length &&
    crypto.timingSafeEqual(actualBuffer, expectedBuffer)
  );
}

function isValidAdminCsrfCookie(value) {
  const [nonce, signature] = String(value || '').split('.');
  if (!nonce || !signature || !/^[a-f0-9]{48}$/i.test(nonce)) return false;

  const expectedSignature = signAdminCsrf(nonce);
  const actualBuffer = Buffer.from(signature, 'hex');
  const expectedBuffer = Buffer.from(expectedSignature, 'hex');

  return (
    actualBuffer.length === expectedBuffer.length &&
    crypto.timingSafeEqual(actualBuffer, expectedBuffer)
  );
}

function timingSafeStringEqual(actual, expected) {
  const actualBuffer = Buffer.from(String(actual || ''));
  const expectedBuffer = Buffer.from(String(expected || ''));
  return (
    actualBuffer.length === expectedBuffer.length &&
    crypto.timingSafeEqual(actualBuffer, expectedBuffer)
  );
}

function isAdminAuthorized(req) {
  const cookies = parseCookies(req);
  return isValidAdminSessionCookie(cookies[adminSessionCookieName]);
}

function ensureAdminCsrfCookie(req, res) {
  const cookies = parseCookies(req);
  const current = cookies[adminCsrfCookieName];
  if (isValidAdminCsrfCookie(current)) {
    return current;
  }
  const nextValue = createAdminCsrfCookieValue();
  res.append('Set-Cookie', `${adminCsrfCookieName}=${nextValue}; ${getAdminCsrfCookieAttrs(req)}; Max-Age=${Math.floor(adminSessionTtlMs / 1000)}`);
  return nextValue;
}

function isSameOriginRequest(req) {
  const origin = String(req.headers.origin || '').trim();
  if (!origin) return true;
  try {
    const originUrl = new URL(origin);
    const host = String(req.headers.host || '').toLowerCase();
    return originUrl.host.toLowerCase() === host;
  } catch {
    return false;
  }
}

function requireAdmin(req, res, next) {
  if (isAdminAuthorized(req)) {
    next();
    return;
  }

  const acceptsHtml = String(req.headers.accept || '').includes('text/html');
  if (acceptsHtml) {
    res.redirect('/admin-login.html');
    return;
  }

  res.status(401).json({ ok: false, message: 'Требуется авторизация администратора.' });
}

function requireAdminMutationSecurity(req, res, next) {
  if (!isSameOriginRequest(req)) {
    return res.status(403).json({ ok: false, message: 'Запрос отклонен.' });
  }

  const cookies = parseCookies(req);
  const csrfCookie = cookies[adminCsrfCookieName];
  const csrfHeader = String(req.headers['x-csrf-token'] || '').trim();
  if (!csrfHeader || csrfHeader !== csrfCookie || !isValidAdminCsrfCookie(csrfCookie)) {
    return res.status(403).json({ ok: false, message: 'Неверный CSRF-токен.' });
  }

  next();
}

function sendFileFromRoot(res, relativePath, options = {}) {
  const absolutePath = path.resolve(__dirname, relativePath);
  if (!absolutePath.startsWith(`${__dirname}${path.sep}`) && absolutePath !== __dirname) {
    return res.status(404).send('Файл не найден.');
  }
  if (options.noStore) {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
  }
  return res.sendFile(absolutePath);
}

function isDeniedStaticPath(pathname) {
  const normalized = String(pathname || '/');
  if (deniedStaticFiles.has(normalized)) return true;
  if (/^\/README(?:-|\.|$)/i.test(normalized)) return true;
  if (/^\/.*\.(?:env|log|map)$/i.test(normalized)) return true;
  return deniedStaticPrefixes.some((prefix) => normalized.startsWith(prefix));
}

const leadSubmissionRateLimit = createRateLimit({
  windowMs: leadWindowMs,
  maxRequests: leadMaxRequests,
  message: 'Слишком много заявок с одного адреса. Попробуйте немного позже.',
});

const supportChatRateLimit = createRateLimit({
  windowMs: supportChatWindowMs,
  maxRequests: supportChatMaxRequests,
  message: 'Слишком много сообщений в чат. Попробуйте немного позже.',
});

function postJsonHttps(hostname, endpointPath, payload) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(payload);
    const req = https.request(
      {
        hostname,
        path: endpointPath,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(data),
        },
      },
      (res) => {
        let raw = '';
        res.on('data', (chunk) => {
          raw += chunk;
        });
        res.on('end', () => {
          const status = Number(res.statusCode || 0);
          if (status < 200 || status >= 300) {
            reject(new Error(`HTTP ${status}: ${raw}`));
            return;
          }
          resolve(raw);
        });
      }
    );

    req.on('error', reject);
    req.write(data);
    req.end();
  });
}

async function sendTelegramNotification({ name, phone, comment, service, files }) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.TELEGRAM_CHAT_ID;

  if (!token || !chatId) {
    return { sent: false, reason: 'telegram_not_configured' };
  }

  const lines = [
    '<b>Новая заявка с сайта</b>',
    '',
    `Имя: ${escapeHtml(name)}`,
    `Телефон: <a href="tel:${escapeHtml(phone)}">${escapeHtml(phone)}</a>`,
    `Комментарий: ${escapeHtml(comment)}`,
    service ? `Услуга: ${escapeHtml(service)}` : null,
    Array.isArray(files) && files.length ? `Файлы: ${files.length} шт.` : null,
    ...(Array.isArray(files)
      ? files.map(
          (item, index) =>
            `Файл ${index + 1}: <a href="${escapeHtml(item.url)}">${escapeHtml(item.name || 'Открыть файл')}</a>`
        )
      : []),
  ].filter(Boolean);

  let lastError = null;
  for (let attempt = 1; attempt <= 4; attempt += 1) {
    try {
      const raw = await postJsonHttps('api.telegram.org', `/bot${token}/sendMessage`, {
        chat_id: chatId,
        text: lines.join('\n'),
        parse_mode: 'HTML',
        disable_web_page_preview: true,
      });
      const parsed = JSON.parse(raw || '{}');
      if (!parsed.ok) {
        throw new Error(`Telegram API error: ${raw}`);
      }
      return { sent: true };
    } catch (error) {
      lastError = error;
      if (attempt < 4) {
        await new Promise((resolve) => setTimeout(resolve, 700 * attempt));
      }
    }
  }

  throw lastError || new Error('Telegram send failed');
}

function createSupportSessionId() {
  return `CB-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
}

function createSupportSessionToken() {
  return crypto.randomBytes(32).toString('hex');
}

function isValidSupportSessionId(value) {
  return /^CB-[A-F0-9]{8}$/.test(String(value || ''));
}

function isValidSupportSessionToken(value) {
  return /^[a-f0-9]{64}$/i.test(String(value || ''));
}

function sanitizeChatMessage(value, maxLength = 1200) {
  return String(value || '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[^\S\n]{2,}/g, ' ').trim())
    .join('\n')
    .replace(/\n{4,}/g, '\n\n\n')
    .trim()
    .slice(0, maxLength);
}

function readSupportChatStore() {
  try {
    if (!fs.existsSync(supportChatsPath)) {
      return { sessions: [] };
    }
    const parsed = JSON.parse(fs.readFileSync(supportChatsPath, 'utf8'));
    return {
      sessions: Array.isArray(parsed.sessions) ? parsed.sessions : [],
    };
  } catch (error) {
    console.error('Failed to read support chats:', error);
    return { sessions: [] };
  }
}

function writeSupportChatStore(store) {
  const sessions = Array.isArray(store.sessions) ? store.sessions : [];
  const trimmed = sessions
    .map((session) => ({
      ...session,
      messages: Array.isArray(session.messages) ? session.messages.slice(-120) : [],
    }))
    .sort((a, b) => String(a.updatedAt || '').localeCompare(String(b.updatedAt || '')))
    .slice(-300);

  fs.writeFileSync(supportChatsPath, `${JSON.stringify({ sessions: trimmed }, null, 2)}\n`, 'utf8');
}

function canAccessSupportSession(session, token) {
  const storedToken = String(session?.token || '');
  const providedToken = String(token || '');
  if (!isValidSupportSessionToken(storedToken) || !isValidSupportSessionToken(providedToken)) {
    return false;
  }
  const storedBuffer = Buffer.from(storedToken, 'hex');
  const providedBuffer = Buffer.from(providedToken, 'hex');
  return (
    storedBuffer.length === providedBuffer.length &&
    crypto.timingSafeEqual(storedBuffer, providedBuffer)
  );
}

function getOrCreateSupportSession(store, sessionId, token, req) {
  const now = new Date().toISOString();
  const existing = isValidSupportSessionId(sessionId)
    ? store.sessions.find((item) => item.id === sessionId)
    : null;
  if (existing && existing.status !== 'closed') {
    if (!canAccessSupportSession(existing, token)) {
      const error = new Error('Чат не найден.');
      error.statusCode = 403;
      throw error;
    }
    existing.updatedAt = now;
    return existing;
  }

  const session = {
    id: createSupportSessionId(),
    token: createSupportSessionToken(),
    status: 'bot',
    createdAt: now,
    updatedAt: now,
    page: '',
    ip: getClientIp(req),
    managerNotified: false,
    messages: [],
  };
  store.sessions.push(session);
  return session;
}

function addSupportMessage(session, role, text, attachments = []) {
  const message = {
    id: crypto.randomUUID(),
    role,
    text: sanitizeChatMessage(text, 1800),
    attachments: Array.isArray(attachments) ? attachments.slice(0, 5) : [],
    createdAt: new Date().toISOString(),
  };
  session.messages = Array.isArray(session.messages) ? session.messages : [];
  session.messages.push(message);
  session.updatedAt = message.createdAt;
  return message;
}

function closeSupportSession(session, closedBy = 'user') {
  session.status = 'closed';
  session.closedAt = new Date().toISOString();
  session.closedBy = closedBy;
  addSupportMessage(
    session,
    'system',
    closedBy === 'manager' ? 'Менеджер завершил диалог.' : 'Диалог завершен.'
  );
}

function buildSupportKnowledge(config = loadSiteConfig()) {
  const services = Array.isArray(config.services) ? config.services : [];
  const prices = Array.isArray(config.prices) ? config.prices : [];
  const serviceLines = services.map((service, index) => {
    const price = service.price || prices[index]?.price || '';
    return `${service.title}${price ? ` — ${price}` : ''}`;
  });
  return {
    phoneDisplay: config.phoneDisplay || defaultSiteConfig.phoneDisplay,
    workSchedule: config.workSchedule || defaultSiteConfig.workSchedule,
    region: config.region || defaultSiteConfig.region,
    serviceLines,
  };
}

function buildSupportBotReply(userText) {
  const text = sanitizeChatMessage(userText).toLowerCase();
  const knowledge = buildSupportKnowledge();
  const wantsHuman =
    /(менеджер|оператор|человек|специалист|позвоните|свяжитесь|жалоб|претензи)/i.test(text);
  const complex =
    wantsHuman ||
    /(точн|итогов|сегодня|сроч|завтра|адрес|фото|пришлю|нестандарт|авари|течет|течь|затоп|договор)/i.test(
      text
    );

  if (complex) {
    return {
      handoff: true,
      text:
        'Передаю вопрос менеджеру. Он увидит переписку в Telegram и ответит здесь. Если вопрос срочный, можно также позвонить нам по телефону.',
    };
  }

  if (/(цен|стоим|сколько|прайс|руб|₽)/i.test(text)) {
    return {
      handoff: false,
      text: `Ориентиры по ценам:\n${knowledge.serviceLines.join(
        '\n'
      )}\n\nТочная стоимость зависит от доступа к узлу, состояния соединений и состава работ. Для точного расчета лучше отправить фото через форму заявки.`,
    };
  }

  if (/(услуг|делаете|можете|счетчик|счётчик|тепл|сантех|умн|saures|саурес|протеч)/i.test(text)) {
    return {
      handoff: false,
      text: `Мы работаем по направлениям:\n${knowledge.serviceLines.join(
        '\n'
      )}\n\nРаботаем по региону: ${knowledge.region}.`,
    };
  }

  if (/(документ|акт|гарант|чек|управляющ|ук)/i.test(text)) {
    return {
      handoff: false,
      text:
        'После работ передаем документы по выполненным работам и установленному оборудованию. Условия гарантии фиксируются в документах.',
    };
  }

  if (/(когда|график|выходн|ноч|24|заявк|работаете)/i.test(text)) {
    return {
      handoff: false,
      text: `${knowledge.workSchedule}. Время выезда мастера согласуем после уточнения задачи.`,
    };
  }

  if (/(телефон|контакт|позвонить|номер)/i.test(text)) {
    return {
      handoff: false,
      text: `Телефон для связи: ${knowledge.phoneDisplay}. Также можете написать вопрос здесь, и я помогу сориентироваться.`,
    };
  }

  if (/(привет|здравств|добрый|доброе)/i.test(text)) {
    return {
      handoff: false,
      text:
        'Здравствуйте! Я помощник Облачного Моста. Могу подсказать по услугам, ценам, документам, графику и заявке. Что нужно сделать?',
    };
  }

  return {
    handoff: true,
    text:
      'Не хочу гадать по вашему вопросу, поэтому передаю его менеджеру. Он посмотрит переписку и ответит здесь.',
  };
}

async function sendSupportTelegramMessage(session, userText, reason = 'handoff') {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = supportTelegramChatId;
  if (!token || !chatId) {
    return { sent: false, reason: 'telegram_not_configured' };
  }

  const recentMessages = (session.messages || [])
    .slice(-8)
    .map((message) => {
      const label =
        message.role === 'user' ? 'Клиент' : message.role === 'manager' ? 'Менеджер' : 'Бот';
      const files = Array.isArray(message.attachments) && message.attachments.length
        ? ` (файлы: ${message.attachments.length})`
        : '';
      return `${label}: ${message.text}${files}`;
    })
    .join('\n');
  const attachmentLines = (session.messages || [])
    .slice(-3)
    .flatMap((message) =>
      Array.isArray(message.attachments)
        ? message.attachments.map(
            (item, index) =>
              `Файл ${index + 1}: <a href="${escapeHtml(item.url)}">${escapeHtml(
                item.name || 'Открыть файл'
              )}</a>`
          )
        : []
    );
  const pageLine = session.page ? `Страница: ${escapeHtml(session.page)}` : null;
  const lines = [
    reason === 'new-user-message'
      ? '<b>Новое сообщение в чате поддержки</b>'
      : '<b>Нужен менеджер в чате поддержки</b>',
    `Чат: <code>${escapeHtml(session.id)}</code>`,
    pageLine,
    '',
    '<b>Последние сообщения:</b>',
    escapeHtml(recentMessages || userText),
    ...attachmentLines,
    '',
    `Ответить: <code>/reply ${escapeHtml(session.id)} ваш ответ</code>`,
    `Завершить: <code>/close ${escapeHtml(session.id)}</code>`,
    'Также можно ответить реплаем на это сообщение.',
  ].filter(Boolean);

  try {
    const raw = await postJsonHttps('api.telegram.org', `/bot${token}/sendMessage`, {
      chat_id: chatId,
      text: lines.join('\n'),
      parse_mode: 'HTML',
      disable_web_page_preview: true,
    });
    const parsed = JSON.parse(raw || '{}');
    if (!parsed.ok) {
      throw new Error(`Telegram API error: ${raw}`);
    }
    return { sent: true };
  } catch (error) {
    console.error('Failed to send support chat to Telegram:', error);
    return { sent: false, reason: error.message };
  }
}

function extractTelegramSupportReply(message) {
  const text = sanitizeChatMessage(message?.text || '', 4000);
  const closeMatch = text.match(/^\/(?:close|done|finish)(?:@\w+)?\s+(CB-[A-F0-9]{8})\s*$/i);
  if (closeMatch) {
    return {
      action: 'close',
      sessionId: closeMatch[1].toUpperCase(),
      text: '',
    };
  }

  const commandMatch = text.match(/^\/reply(?:@\w+)?\s+(CB-[A-F0-9]{8})\s+([\s\S]+)/i);
  if (commandMatch) {
    return {
      action: 'reply',
      sessionId: commandMatch[1].toUpperCase(),
      text: sanitizeChatMessage(commandMatch[2], 1800),
    };
  }

  const replyText = String(message?.reply_to_message?.text || '');
  const sessionMatch = replyText.match(/Чат:\s*(CB-[A-F0-9]{8})/i);
  if (sessionMatch && text) {
    return {
      action: 'reply',
      sessionId: sessionMatch[1].toUpperCase(),
      text,
    };
  }

  return null;
}

async function processTelegramSupportMessage(message) {
  const chatId = String(message?.chat?.id || '');
  if (!message || !supportTelegramChatId || chatId !== String(supportTelegramChatId)) {
    return { ok: true, ignored: true };
  }

  const reply = extractTelegramSupportReply(message);
  if (!reply || (!reply.text && reply.action !== 'close')) {
    return { ok: true, ignored: true };
  }

  const store = readSupportChatStore();
  const session = store.sessions.find((item) => item.id === reply.sessionId);
  if (!session) {
    await postJsonHttps('api.telegram.org', `/bot${process.env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
      chat_id: supportTelegramChatId,
      text: `Чат ${reply.sessionId} не найден.`,
    }).catch(() => null);
    return { ok: true, notFound: true };
  }

  if (reply.action === 'close') {
    closeSupportSession(session, 'manager');
  } else {
    session.status = 'manager';
    addSupportMessage(session, 'manager', reply.text);
  }
  writeSupportChatStore(store);
  return { ok: true, sessionId: session.id, status: session.status };
}

async function pollSupportTelegramUpdates() {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!supportTelegramPolling || !token || !supportTelegramChatId) return;

  try {
    const payload = {
      timeout: 0,
      allowed_updates: ['message', 'edited_message'],
    };
    if (supportTelegramUpdateOffset > 0) {
      payload.offset = supportTelegramUpdateOffset;
    }

    const raw = await postJsonHttps('api.telegram.org', `/bot${token}/getUpdates`, payload);
    const parsed = JSON.parse(raw || '{}');
    if (!parsed.ok || !Array.isArray(parsed.result)) return;

    for (const update of parsed.result) {
      supportTelegramUpdateOffset = Math.max(
        supportTelegramUpdateOffset,
        Number(update.update_id || 0) + 1
      );
      const message = update.message || update.edited_message;
      if (message) {
        await processTelegramSupportMessage(message);
      }
    }
  } catch (error) {
    console.error('Failed to poll Telegram support updates:', error.message);
  }
}

app.get('/admin-login.html', (_req, res) => {
  sendFileFromRoot(res, 'admin-login.html', { noStore: true });
});

app.post('/api/admin/login', (req, res) => {
  if (!adminPassword) {
    return res.status(500).json({
      ok: false,
      message: 'Пароль админ-панели не задан на сервере.',
    });
  }

  const now = Date.now();
  cleanupMap(loginAttempts, now);
  const ip = getClientIp(req);
  const current = loginAttempts.get(ip);
  if (current && current.count >= loginMaxAttempts && current.resetAt > now) {
    return res.status(429).json({
      ok: false,
      message: 'Слишком много неудачных попыток входа. Попробуйте позже.',
    });
  }

  const password = String(req.body.password || '');
  if (password !== adminPassword) {
    if (!current || current.resetAt <= now) {
      loginAttempts.set(ip, { count: 1, resetAt: now + loginWindowMs });
    } else {
      current.count += 1;
    }
    return res.status(401).json({ ok: false, message: 'Неверный пароль.' });
  }

  loginAttempts.delete(ip);

  const sessionCookie = `${adminSessionCookieName}=${encodeURIComponent(
    createAdminSessionCookieValue(now)
  )}; ${getAdminCookieAttrs(req)}; Max-Age=${Math.floor(adminSessionTtlMs / 1000)}`;
  const csrfCookie = `${adminCsrfCookieName}=${createAdminCsrfCookieValue()}; ${getAdminCsrfCookieAttrs(
    req
  )}; Max-Age=${Math.floor(adminSessionTtlMs / 1000)}`;
  res.setHeader('Set-Cookie', [sessionCookie, csrfCookie]);
  return res.json({ ok: true });
});

app.post('/api/admin/logout', (req, res) => {
  res.setHeader(
    'Set-Cookie',
    [
      `${adminSessionCookieName}=; ${getAdminCookieAttrs(req)}; Max-Age=0`,
      `${adminCsrfCookieName}=; ${getAdminCsrfCookieAttrs(req)}; Max-Age=0`,
    ]
  );
  return res.json({ ok: true });
});

app.get('/admin', (_req, res) => {
  res.redirect('/admin.html');
});

app.get('/admin.html', requireAdmin, (_req, res) => {
  sendFileFromRoot(res, 'admin.html', { noStore: true });
});

app.get('/admin.js', requireAdmin, (_req, res) => {
  sendFileFromRoot(res, 'admin.js', { noStore: true });
});

app.get('/api/site-config', (_req, res) => {
  res.json({
    ok: true,
    config: loadSiteConfig(),
  });
});

app.get('/api/admin/config', requireAdmin, (_req, res) => {
  res.json({
    ok: true,
    config: loadSiteConfig(),
  });
});

app.get('/api/admin/csrf', requireAdmin, (req, res) => {
  const token = ensureAdminCsrfCookie(req, res);
  res.json({ ok: true, token });
});

app.post('/api/admin/config', requireAdmin, requireAdminMutationSecurity, (req, res) => {
  const payload = req.body && typeof req.body === 'object' ? req.body : {};
  const savedConfig = saveSiteConfig(payload);
  return res.json({
    ok: true,
    message: 'Настройки сайта сохранены.',
    config: savedConfig,
  });
});

app.get('/api/admin/leads-export', requireAdmin, (_req, res) => {
  ensureLeadsCsvFile();
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="zayavki-excel.csv"');
  res.sendFile(leadsCsvPath);
});

app.get('/uploads/:filename', (req, res) => {
  const filename = safeFilename(req.params.filename);
  const { expires, sig } = req.query || {};

  if (!isAllowedPublicFileRequest(filename, expires, sig)) {
    return res.status(403).send('Доступ к файлу запрещен.');
  }

  const absolutePath = path.join(uploadDir, filename);
  if (!fs.existsSync(absolutePath)) {
    return res.status(404).send('Файл не найден.');
  }

  res.setHeader('Content-Type', 'application/octet-stream');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Disposition', `attachment; filename="${filename.replace(/"/g, '')}"`);
  return res.sendFile(absolutePath);
});

app.post('/api/support-chat/message', supportChatRateLimit, upload.array('files', 5), async (req, res) => {
  try {
    const messageText = sanitizeChatMessage(req.body?.message, 1200);
    const page = sanitizeChatMessage(req.body?.page, 300);
    const uploadedFiles = Array.isArray(req.files) ? req.files : [];
    if (!messageText && !uploadedFiles.length) {
      return res.status(400).json({ ok: false, message: 'Напишите вопрос.' });
    }

    const attachments = uploadedFiles.map((file) => ({
      name: file.originalname,
      url: buildSignedFileUrl(req, file.filename),
      type: file.mimetype,
      size: file.size,
    }));

    const store = readSupportChatStore();
    const session = getOrCreateSupportSession(store, req.body?.sessionId, req.body?.sessionToken, req);
    if (page) session.page = page;
    addSupportMessage(session, 'user', messageText || 'Прикреплены файлы.', attachments);

    let telegramResult = { sent: false, reason: 'not_needed' };
    if (session.status === 'manager') {
      telegramResult = await sendSupportTelegramMessage(session, messageText, 'new-user-message');
    } else {
      const botReply = uploadedFiles.length
        ? {
            handoff: true,
            text:
              'Вижу прикрепленные файлы. Передаю сообщение менеджеру, он посмотрит материалы и ответит здесь.',
          }
        : buildSupportBotReply(messageText);
      addSupportMessage(session, 'bot', botReply.text);
      if (botReply.handoff) {
        session.status = 'manager';
        telegramResult = await sendSupportTelegramMessage(session, messageText, 'handoff');
        session.managerNotified = telegramResult.sent || session.managerNotified;
      }
    }

    writeSupportChatStore(store);
    return res.json({
      ok: true,
      sessionId: session.id,
      sessionToken: session.token,
      status: session.status,
      telegram: telegramResult,
      messages: session.messages.slice(-60),
    });
  } catch (error) {
    console.error('Support chat message failed:', error);
    return res
      .status(error.statusCode || 500)
      .json({ ok: false, message: error.statusCode ? error.message : 'Не удалось отправить сообщение.' });
  }
});

app.post('/api/support-chat/close', supportChatRateLimit, (req, res) => {
  const sessionId = String(req.body?.sessionId || '').trim().toUpperCase();
  const sessionToken = String(req.body?.sessionToken || '').trim();
  if (!isValidSupportSessionId(sessionId)) {
    return res.status(400).json({ ok: false, message: 'Чат не найден.' });
  }

  const store = readSupportChatStore();
  const session = store.sessions.find((item) => item.id === sessionId);
  if (!session) {
    return res.status(404).json({ ok: false, message: 'Чат не найден.' });
  }
  if (!canAccessSupportSession(session, sessionToken)) {
    return res.status(403).json({ ok: false, message: 'Чат не найден.' });
  }

  if (session.status !== 'closed') {
    closeSupportSession(session, 'user');
    writeSupportChatStore(store);
  }

  return res.json({
    ok: true,
    sessionId: session.id,
    sessionToken: session.token,
    status: session.status,
    messages: (session.messages || []).slice(-80),
  });
});

app.get('/api/support-chat/messages', supportChatRateLimit, (req, res) => {
  const sessionId = String(req.query?.sessionId || '').trim().toUpperCase();
  const sessionToken = String(req.query?.sessionToken || '').trim();
  if (!isValidSupportSessionId(sessionId)) {
    return res.status(400).json({ ok: false, message: 'Чат не найден.' });
  }

  const store = readSupportChatStore();
  const session = store.sessions.find((item) => item.id === sessionId);
  if (!session) {
    return res.status(404).json({ ok: false, message: 'Чат не найден.' });
  }
  if (!canAccessSupportSession(session, sessionToken)) {
    return res.status(403).json({ ok: false, message: 'Чат не найден.' });
  }

  return res.json({
    ok: true,
    sessionId: session.id,
    sessionToken: session.token,
    status: session.status,
    messages: (session.messages || []).slice(-80),
  });
});

app.post('/api/support-chat/telegram/:secret', async (req, res) => {
  if (!supportTelegramWebhookSecret || !timingSafeStringEqual(req.params.secret, supportTelegramWebhookSecret)) {
    return res.status(404).json({ ok: false });
  }
  if (
    supportTelegramSecretToken &&
    !timingSafeStringEqual(req.headers['x-telegram-bot-api-secret-token'], supportTelegramSecretToken)
  ) {
    return res.status(404).json({ ok: false });
  }

  const message = req.body?.message || req.body?.edited_message || null;
  const result = await processTelegramSupportMessage(message);
  return res.json(result);
});

app.use('/assets', express.static(path.join(__dirname, 'assets'), {
  dotfiles: 'deny',
  index: false,
  setHeaders: (res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
  },
}));

app.use((req, res, next) => {
  const pathname = getRequestPathname(req);
  if (isDeniedStaticPath(pathname)) {
    return res.status(404).send('Файл не найден.');
  }
  next();
});

app.get('/', (_req, res) => {
  sendFileFromRoot(res, 'index.html');
});

app.get('/:page', (req, res, next) => {
  const page = safeFilename(req.params.page);
  if (publicHtmlPages.has(page) || publicRootFiles.has(page)) {
    return sendFileFromRoot(res, page);
  }
  next();
});

app.post('/api/leads', leadSubmissionRateLimit, upload.array('files', 5), async (req, res) => {
  try {
    const name = String(req.body.name || '').trim().replace(/\s{2,}/g, ' ');
    const rawPhone = String(req.body.phone || '').trim();
    const phone = normalizePhone(rawPhone);
    const comment = String(req.body.comment || '').trim().replace(/\s{2,}/g, ' ');
    const service = String(req.body.service || '').trim().slice(0, 120);

    const uploadedFiles = Array.isArray(req.files) ? req.files : [];
    const rejectLead = (status, message) => {
      cleanupUploadedFiles(uploadedFiles);
      return res.status(status).json({ ok: false, message });
    };

    if (!name || !rawPhone || !comment || uploadedFiles.length === 0) {
      return rejectLead(400, 'Обязательные поля: имя, телефон, комментарий и хотя бы 1 файл.');
    }

    if (uploadedFiles.length > 5) {
      return rejectLead(400, 'Можно прикрепить не более 5 файлов.');
    }

    if (!isValidName(name)) {
      return rejectLead(400, 'Имя: 2-49 символов, только буквы, пробел или дефис.');
    }

    if (!phone) {
      return rejectLead(400, 'Телефон должен быть в формате +7XXXXXXXXXX.');
    }

    if (!isValidComment(comment)) {
      return rejectLead(400, 'Комментарий: до 500 символов и без спецсимволов.');
    }

    const createdAt = new Date();
    const leadId = createLeadId(createdAt);

    const files = uploadedFiles.map((file) => ({
      name: file.originalname,
      url: buildSignedFileUrl(req, file.filename),
    }));

    const googleSheetsResult = await sendLeadToGoogleSheets({
      leadId,
      createdAtIso: createdAt.toISOString(),
      name,
      phone,
      comment,
      service,
      files,
    }).catch((error) => ({
      created: false,
      reason: error.message,
    }));

    const deliveredFiles = getDeliveredFilesFromGoogleSheetsResult(googleSheetsResult, files);
    if (googleSheetsResult.created && deliveredFiles !== files) {
      cleanupUploadedFiles(uploadedFiles);
    }

    const [telegramResult, excelArchiveResult] = await Promise.all([
      sendTelegramNotification({
        name,
        phone,
        comment,
        service,
        files: deliveredFiles,
      }).catch((error) => ({ sent: false, reason: error.message })),
      saveLeadToExcelFile({ name, phone, comment, service, files: deliveredFiles }).catch((error) => ({
        created: false,
        reason: error.message,
      })),
    ]);

    if (
      !telegramResult.sent &&
      !excelArchiveResult.created &&
      !googleSheetsResult.created
    ) {
      return res.status(502).json({
        ok: false,
        message: 'Не удалось доставить заявку ни в один канал.',
        delivery: {
          telegram: telegramResult,
          excelArchive: excelArchiveResult,
          googleSheets: googleSheetsResult,
        },
      });
    }

    return res.json({
      ok: true,
      message: 'Заявка принята.',
      delivery: {
        telegram: telegramResult,
        excelArchive: excelArchiveResult,
        googleSheets: googleSheetsResult,
      },
    });
  } catch (error) {
    return res.status(500).json({
      ok: false,
      message: error.message || 'Внутренняя ошибка сервера.',
    });
  }
});

app.post('/api/admin/upload-video', requireAdmin, requireAdminMutationSecurity, mediaUpload.single('video'), (req, res) => {
  if (!req.file) {
    return res.status(400).json({ ok: false, message: 'Видео не загружено.' });
  }

  const relativePath = `assets/media/${req.file.filename}`;
  return res.json({
    ok: true,
    message: 'Видео загружено.',
    path: relativePath,
  });
});

app.post('/api/admin/upload-image', requireAdmin, requireAdminMutationSecurity, imageUpload.single('image'), (req, res) => {
  if (!req.file) {
    return res.status(400).json({ ok: false, message: 'Изображение не загружено.' });
  }

  const relativePath = `assets/admin/${req.file.filename}`;
  return res.json({
    ok: true,
    message: 'Изображение загружено.',
    path: relativePath,
  });
});

app.use((err, _req, res, _next) => {
  if (err instanceof multer.MulterError) {
    if (err.code === 'LIMIT_UNEXPECTED_FILE') {
      return res.status(400).json({ ok: false, message: 'Можно прикрепить не более 5 файлов.' });
    }
    return res.status(400).json({ ok: false, message: `Ошибка файла: ${err.message}` });
  }

  return res.status(400).json({ ok: false, message: err.message || 'Ошибка запроса.' });
});

app.listen(port, () => {
  console.log(`Server is running on http://localhost:${port}`);
  if (supportTelegramPolling) {
    console.log('Support Telegram polling is enabled.');
    pollSupportTelegramUpdates();
    setInterval(pollSupportTelegramUpdates, 3500).unref();
  }
});
