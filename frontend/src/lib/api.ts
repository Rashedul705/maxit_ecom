import {
  Category,
  Banner,
  Brand,
  Seller,
  PageItem,
  SiteSetting,
  Product,
  ProductsResponse,
  SearchSuggestion,
  Order,
  DashboardStats,
  AdminAuthResponse,
  AdminUser,
  Review,
  ProductReviewsResponse
} from './types';

const getApiBase = () => {
  if (process.env.NEXT_PUBLIC_API_URL) return process.env.NEXT_PUBLIC_API_URL;
  if (process.env.API_URL) return process.env.API_URL;
  if (typeof window !== 'undefined' && window.location.hostname.includes('esp32.site')) {
    return 'https://maxitecomapi.maxapi.esp32.site/api/v1';
  }
  if (process.env.NODE_ENV === 'production') {
    return 'https://maxitecomapi.maxapi.esp32.site/api/v1';
  }
  return 'http://localhost:5002/api/v1';
};

const API_BASE = getApiBase();

async function fetchJson<T>(url: string, options: RequestInit = {}): Promise<T> {
  const defaultHeaders: HeadersInit = {
    'Content-Type': 'application/json',
    ...(options.headers || {})
  };
  const method = (options.method || 'GET').toUpperCase();
  const canRetry = method === 'GET' || method === 'HEAD';

  const runFetch = () => fetch(url, {
    ...options,
    headers: defaultHeaders,
    cache: options.cache || 'no-store'
  });

  let res: Response;
  try {
    res = await runFetch();
    if (canRetry && (res.status === 429 || res.status >= 502)) {
      await new Promise(resolve => setTimeout(resolve, 250));
      res = await runFetch();
    }
  } catch (networkErr) {
    if (!canRetry) throw networkErr;
    await new Promise(resolve => setTimeout(resolve, 250));
    res = await runFetch();
  }

  const json = await res.json();

  if (!res.ok || !json.success) {
    const errorMsg = json.message || `Request failed with status ${res.status}`;
    const err = new Error(errorMsg);
    (err as unknown as { status: number }).status = res.status;
    throw err;
  }

  return json.data as T;
}

export const api = {
  // Categories
  getCategories: (params?: { all?: boolean; tree?: boolean }) => {
    const query = new URLSearchParams();
    if (params?.all) query.set('all', 'true');
    if (params?.tree) query.set('tree', 'true');
    const qs = query.toString();
    return fetchJson<Category[]>(`${API_BASE}/categories${qs ? `?${qs}` : ''}`);
  },
  getCategoryTree: () => fetchJson<Category[]>(`${API_BASE}/categories/tree`),
  getCategory: (slug: string) => fetchJson<Category>(`${API_BASE}/categories/${slug}`),

  // Banners
  getBanners: () => fetchJson<Banner[]>(`${API_BASE}/banners`),

  // Brands
  getBrands: () => fetchJson<Brand[]>(`${API_BASE}/brands`),
  getAllBrands: () => fetchJson<Brand[]>(`${API_BASE}/brands?all=true`),
  getBrand: (slug: string) => fetchJson<Brand>(`${API_BASE}/brands/${slug}`),

  // Sellers
  getSellers: () => fetchJson<Seller[]>(`${API_BASE}/sellers`),
  getSeller: (slug: string) => fetchJson<Seller>(`${API_BASE}/sellers/${slug}`),

  // Pages
  getPage: (slug: string) => fetchJson<PageItem>(`${API_BASE}/pages/${slug}`),

  // Settings
  getSettings: () => fetchJson<SiteSetting>(`${API_BASE}/settings`),

  // Complaints
  submitComplaint: (data: { customerName: string; phone: string; email?: string; orderNumber?: string; category: string; description: string; photo?: string }) =>
    fetchJson<{ id: string; ticketNumber: string }>(`${API_BASE}/complaints`, {
      method: 'POST',
      body: JSON.stringify(data)
    }),

  // Newsletter
  subscribeNewsletter: (email: string) =>
    fetchJson<{ email: string }>(`${API_BASE}/subscribers`, {
      method: 'POST',
      body: JSON.stringify({ email })
    }),

  // Products
  getProducts: (params: {
    category?: string;
    sub?: string;
    subcategory?: string;
    search?: string;
    brand?: string;
    minPrice?: number | string;
    maxPrice?: number | string;
    inStock?: boolean | string;
    sort?: string;
    page?: number;
    limit?: number;
  } = {}) => {
    const query = new URLSearchParams();
    if (params.category) query.set('category', params.category);
    if (params.sub || params.subcategory) query.set('sub', params.sub || params.subcategory || '');
    if (params.search) query.set('search', params.search);
    if (params.brand) query.set('brand', params.brand);
    if (params.minPrice !== undefined && params.minPrice !== '') query.set('minPrice', String(params.minPrice));
    if (params.maxPrice !== undefined && params.maxPrice !== '') query.set('maxPrice', String(params.maxPrice));
    if (params.inStock !== undefined && params.inStock !== '') query.set('inStock', String(params.inStock));
    if (params.sort) query.set('sort', params.sort);
    if (params.page) query.set('page', String(params.page));
    if (params.limit) query.set('limit', String(params.limit));

    return fetchJson<ProductsResponse>(`${API_BASE}/products?${query.toString()}`);
  },

  getDeals: (limit = 10) => fetchJson<Product[]>(`${API_BASE}/products/deals?limit=${limit}`),
  getNewArrivals: (limit = 10) => fetchJson<Product[]>(`${API_BASE}/products/new?limit=${limit}`),
  getFeatured: (limit = 10) => fetchJson<Product[]>(`${API_BASE}/products/featured?limit=${limit}`),
  getProduct: (slug: string) => fetchJson<Product>(`${API_BASE}/products/${slug}`),
  getProductReviews: (slug: string) => fetchJson<ProductReviewsResponse>(`${API_BASE}/products/${slug}/reviews`),
  submitProductReview: (slug: string, review: { author: string; rating: number; title: string; comment: string }) =>
    fetchJson<Review>(`${API_BASE}/products/${slug}/reviews`, {
      method: 'POST',
      body: JSON.stringify(review)
    }),
  voteReviewHelpful: (reviewId: string) =>
    fetchJson<{ helpfulCount: number }>(`${API_BASE}/products/reviews/${reviewId}/helpful`, {
      method: 'POST'
    }),

  // Live Search Suggestions
  getSearchSuggestions: (q: string) => {
    if (!q || !q.trim()) return Promise.resolve([]);
    return fetchJson<SearchSuggestion[]>(`${API_BASE}/search/suggestions?q=${encodeURIComponent(q.trim())}`);
  },

  // Orders
  createOrder: (orderData: {
    customerName: string;
    phone: string;
    address: string;
    division: string;
    district: string;
    area: string;
    items: { id: string; quantity: number }[];
    paymentMethod: string;
    note?: string;
    couponCode?: string;
  }) => fetchJson<Order>(`${API_BASE}/orders`, {
    method: 'POST',
    body: JSON.stringify(orderData)
  }),

  // Coupons
  verifyCoupon: (code: string, subtotal: number = 0) => fetchJson<{
    valid: boolean;
    code: string;
    description?: string;
    discountType: 'percent' | 'fixed';
    discountValue: number;
    discountAmount: number;
    message?: string;
  }>(`${API_BASE}/coupons/verify`, {
    method: 'POST',
    body: JSON.stringify({ code, subtotal })
  }),

  trackOrder: (orderNumber?: string, phone?: string) => {
    const query = new URLSearchParams();
    if (orderNumber) query.set('orderNumber', orderNumber);
    if (phone) query.set('phone', phone);
    return fetchJson<Order[]>(`${API_BASE}/orders/track?${query.toString()}`);
  },

  // Customer Auth
  customerRegister: (data: { name: string; email: string; phone?: string; password: string; address?: string }) => fetchJson<{ token: string; user: any }>(`${API_BASE}/auth/customer/register`, {
    method: 'POST',
    body: JSON.stringify(data)
  }),

  customerLogin: (data: { email: string; password: string }) => fetchJson<{ token: string; user: any }>(`${API_BASE}/auth/customer/login`, {
    method: 'POST',
    body: JSON.stringify(data)
  }),

  getCustomerProfile: (token: string) => fetchJson<{ user: any; orders: Order[] }>(`${API_BASE}/auth/customer/profile`, {
    headers: { 'Authorization': `Bearer ${token}` }
  }),

  updateCustomerProfile: (data: { name?: string; phone?: string; addresses?: any[] }, token: string) => fetchJson<any>(`${API_BASE}/auth/customer/profile`, {
    method: 'PUT',
    headers: { 'Authorization': `Bearer ${token}` },
    body: JSON.stringify(data)
  }),

  // Wishlist
  getWishlist: (token: string) => fetchJson<Product[]>(`${API_BASE}/wishlist`, {
    headers: { 'Authorization': `Bearer ${token}` }
  }),

  addToWishlist: (productId: string, token: string) => fetchJson<string[]>(`${API_BASE}/wishlist`, {
    method: 'POST',
    headers: { 'Authorization': `Bearer ${token}` },
    body: JSON.stringify({ productId })
  }),

  removeFromWishlist: (productId: string, token: string) => fetchJson<string[]>(`${API_BASE}/wishlist/${productId}`, {
    method: 'DELETE',
    headers: { 'Authorization': `Bearer ${token}` }
  }),

  // Admin Auth APIs
  adminLogin: (credentials: { email: string; password: string }) => fetchJson<AdminAuthResponse>(`${API_BASE}/admin/login`, {
    method: 'POST',
    body: JSON.stringify(credentials)
  }),

  verifyAdminSession: (token: string) => fetchJson<{ valid: boolean; user: AdminUser }>(`${API_BASE}/admin/verify`, {
    headers: { 'x-admin-token': token }
  }),

  // Admin APIs (token passed from localStorage or session)
  getAdminDashboard: (token: string) => fetchJson<DashboardStats>(`${API_BASE}/admin/dashboard`, {
    headers: { 'x-admin-token': token }
  }),

  getAdminOrders: (token: string) => fetchJson<Order[]>(`${API_BASE}/admin/orders`, {
    headers: { 'x-admin-token': token }
  }),

  updateOrderStatus: (id: string, status: string, token: string) => fetchJson<Order>(`${API_BASE}/admin/orders/${id}/status`, {
    method: 'PATCH',
    headers: { 'x-admin-token': token },
    body: JSON.stringify({ status })
  }),

  createProduct: (data: Partial<Product>, token: string) => fetchJson<Product>(`${API_BASE}/admin/products`, {
    method: 'POST',
    headers: { 'x-admin-token': token },
    body: JSON.stringify(data)
  }),

  updateProduct: (id: string, data: Partial<Product>, token: string) => fetchJson<Product>(`${API_BASE}/admin/products/${id}`, {
    method: 'PUT',
    headers: { 'x-admin-token': token },
    body: JSON.stringify(data)
  }),

  deleteProduct: (id: string, token: string) => fetchJson<Product>(`${API_BASE}/admin/products/${id}`, {
    method: 'DELETE',
    headers: { 'x-admin-token': token }
  })
};
