const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '.env') });
const express = require('express');
const cors = require('cors');
const rateLimit = require('express-rate-limit');
const mongoose = require('mongoose');

// Route imports
const authRoutes = require('./routes/authRoutes');
const categoryRoutes = require('./routes/categoryRoutes');
const productRoutes = require('./routes/productRoutes');
const brandRoutes = require('./routes/brandRoutes');
const bannerRoutes = require('./routes/bannerRoutes');
const orderRoutes = require('./routes/orderRoutes');
const complaintRoutes = require('./routes/complaintRoutes');
const sellerRoutes = require('./routes/sellerRoutes');
const pageRoutes = require('./routes/pageRoutes');
const settingRoutes = require('./routes/settingRoutes');
const subscriberRoutes = require('./routes/subscriberRoutes');
const uploadRoutes = require('./routes/uploadRoutes');
const adminRoutes = require('./routes/adminRoutes');
const couponRoutes = require('./routes/couponRoutes');
const wishlistRoutes = require('./routes/wishlistRoutes');
const contactRoutes = require('./routes/contactRoutes');

const { errorHandler, notFoundHandler } = require('./middleware/errorHandler');
const { successResponse } = require('./utils/response');
const db = require('./services/dbStore');

const app = express();
app.set('trust proxy', 1);
const PORT = process.env.PORT || 5002;
const CLIENT_URL = process.env.CLIENT_URL || 'http://localhost:3000';
const ADMIN_URL = process.env.ADMIN_URL || 'http://localhost:5173';

// MongoDB Connection
let mongoConnError = null;
if (process.env.MONGODB_URI) {
  mongoose.connect(process.env.MONGODB_URI)
    .then(() => {
      mongoConnError = null;
      console.log('🍃 MongoDB connected successfully via MONGODB_URI');
    })
    .catch(err => {
      mongoConnError = err.message;
      console.warn('⚠️ MongoDB connection error (falling back to memory):', err.message);
    });
} else {
  console.log('ℹ️ MONGODB_URI not provided; running API in in-memory seed mode.');
}

// Middlewares
app.use(cors({
  origin: (origin, callback) => {
    if (!origin) return callback(null, true);
    if (
      origin.includes('localhost') ||
      origin.includes('127.0.0.1') ||
      origin.includes('esp32.site') ||
      origin === CLIENT_URL ||
      origin === ADMIN_URL
    ) {
      return callback(null, true);
    }
    return callback(new Error('Origin not allowed by CORS'));
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'x-admin-token']
}));

function getClientIp(req) {
  const cfIp = req.headers['cf-connecting-ip'];
  const realIp = req.headers['x-real-ip'];
  const fwd = req.headers['x-forwarded-for'];
  const raw =
    (typeof cfIp === 'string' && cfIp.trim()) ||
    (typeof realIp === 'string' && realIp.trim()) ||
    (typeof fwd === 'string' && fwd.split(',')[0].trim()) ||
    req.ip ||
    req.socket?.remoteAddress ||
    '';
  return String(raw).replace(/^::ffff:/, '').trim() || 'unknown';
}

function isPrivateOrLoopbackIp(ip) {
  return (
    !ip ||
    ip === '127.0.0.1' ||
    ip === '::1' ||
    ip.startsWith('10.') ||
    ip.startsWith('192.168.') ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(ip)
  );
}

const PUBLIC_READ_PREFIXES = /^\/(categories|products|brands|banners|settings|pages|sellers|health)/;

// Rate limiting — must be after CORS, before routes
const globalLimiter = rateLimit({
  windowMs: 60 * 1000,       // 1 minute
  max: 1500,                  // 1500 requests per minute per real client IP
  standardHeaders: true,
  legacyHeaders: false,
  validate: false,
  keyGenerator: (req) => getClientIp(req),
  message: { success: false, message: 'Too many requests, please slow down.' },
  skip: (req) => {
    if (req.path === '/upload/proxy-image' || req.path === '/health') return true;
    // Public catalog GET/HEAD reads (and Next.js SSR fetches) must never break storefront product/category rendering
    if ((req.method === 'GET' || req.method === 'HEAD') && PUBLIC_READ_PREFIXES.test(req.path)) return true;
    // Authenticated admin requests (other than login) bypass general public rate limit
    if (req.path !== '/admin/login' && (req.headers['x-admin-token'] || req.headers['authorization']?.startsWith('Bearer '))) {
      return true;
    }
    const hasProxyHeader = Boolean(req.headers['cf-connecting-ip'] || req.headers['x-real-ip'] || req.headers['x-forwarded-for']);
    if (!hasProxyHeader && isPrivateOrLoopbackIp(getClientIp(req))) return true;
    return false;
  }
});
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,  // 15 minutes
  max: 30,                    // 30 failed login attempts per 15 min per real IP
  skipSuccessfulRequests: true,
  standardHeaders: true,
  legacyHeaders: false,
  validate: false,
  keyGenerator: (req) => getClientIp(req),
  message: { success: false, message: 'Too many login attempts. Please try again in 15 minutes.' }
});
app.use('/api/v1/admin/login', loginLimiter);
app.use('/api/v1/', globalLimiter);

app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Static uploads serving
app.use('/uploads', express.static(path.join(__dirname, 'uploads')));

// Request Logger (Development)
app.use((req, res, next) => {
  console.log(`[${new Date().toISOString()}] ${req.method} ${req.originalUrl}`);
  next();
});

// API Routes
const apiRouter = express.Router();

// Health Check
apiRouter.get('/health', (req, res) => {
  const mongoStates = ['disconnected', 'connected', 'connecting', 'disconnecting'];
  return successResponse(res, {
    status: 'healthy',
    timestamp: new Date().toISOString(),
    uptime: process.uptime(),
    environment: process.env.NODE_ENV || 'development',
    db: {
      hasUri: !!process.env.MONGODB_URI,
      state: mongoStates[mongoose.connection.readyState] || 'unknown',
      readyState: mongoose.connection.readyState,
      error: mongoConnError
    }
  }, 'MaxiTShop API is operational');
});

// Mount Resource Routes under /api/v1
apiRouter.use('/auth', authRoutes);
apiRouter.use('/categories', categoryRoutes);
apiRouter.use('/products', productRoutes);
apiRouter.use('/brands', brandRoutes);
apiRouter.use('/banners', bannerRoutes);
apiRouter.use('/orders', orderRoutes);
apiRouter.use('/complaints', complaintRoutes);
apiRouter.use('/sellers', sellerRoutes);
apiRouter.use('/pages', pageRoutes);
apiRouter.use('/settings', settingRoutes);
apiRouter.use('/newsletter', subscriberRoutes);
apiRouter.use('/subscribers', subscriberRoutes);
apiRouter.use('/upload', uploadRoutes);
apiRouter.use('/admin', adminRoutes);
apiRouter.use('/coupons', couponRoutes);
apiRouter.use('/wishlist', wishlistRoutes);
apiRouter.use('/contact', contactRoutes);

// Search suggestions
apiRouter.get('/search/suggestions', async (req, res, next) => {
  try {
    const suggestions = await db.getSearchSuggestions(req.query.q);
    return successResponse(res, suggestions);
  } catch (err) {
    next(err);
  }
});

// Mount under /api/v1
app.use('/api/v1', apiRouter);

// Redirect /admin to the frontend admin portal
app.get(['/admin', '/admin/*'], (req, res) => {
  const isLocal = req.headers.host && (req.headers.host.includes('localhost') || req.headers.host.includes('127.0.0.1'));
  const frontendAdminUrl = isLocal ? 'http://localhost:3001/admin' : `${CLIENT_URL}/admin`;
  return res.redirect(302, frontendAdminUrl);
});

// Root fallback
app.get('/', (req, res) => {
  const isLocal = req.headers.host && (req.headers.host.includes('localhost') || req.headers.host.includes('127.0.0.1'));
  const frontendAdminUrl = isLocal ? 'http://localhost:3001/admin' : `${CLIENT_URL}/admin`;
  return successResponse(res, {
    name: 'MaxiTShop API Server',
    version: '1.0.0',
    adminDashboard: frontendAdminUrl,
    documentation: '/api/v1/health'
  }, 'Welcome to MaxiTShop API Server');
});

// 404 & Central Error Handling
app.use(notFoundHandler);
app.use(errorHandler);

// Prevent unhandled rejections and socket timeouts from crashing the process
process.on('unhandledRejection', (reason) => {
  console.warn('⚠️ [Process] Unhandled Rejection:', reason?.message || reason);
});

process.on('uncaughtException', (err) => {
  if (err && (err.code === 'ETIMEDOUT' || err.code === 'ECONNRESET' || err.message?.includes('ETIMEDOUT') || err.message?.includes('ECONNRESET'))) {
    console.warn('⚠️ [Process] Suppressed socket error:', err.code || err.message);
    return;
  }
  console.error('💥 Uncaught Exception:', err);
});

// Start Server
if (require.main === module) {
  app.listen(PORT, async () => {
    console.log(`🚀 MaxiTShop Express Server running on port ${PORT}`);
    console.log(`📡 Base API URL: http://localhost:${PORT}/api/v1`);
    console.log(`🔒 Admin Token Configured: ${process.env.ADMIN_TOKEN ? 'YES' : 'DEFAULT'}`);

    // Verify SMTP Email Service & Start Inbound Email Sync
    try {
      const emailService = require('./services/emailService');
      await emailService.verifyConnection();

      const emailSyncService = require('./services/emailSyncService');
      emailSyncService.startAutoSync(30000);
    } catch (e) {
      console.warn('⚠️ [SMTP/EmailSync] Error:', e.message);
    }
  });
}

module.exports = app;
