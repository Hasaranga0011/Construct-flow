import { getApiUrl, normalizeFetchError } from '../lib/apiUrl';
import { supabase } from '../lib/supabase';


const apiCache = new Map<string, { data: any, timestamp: number, promise?: Promise<any> }>();
const freshRequests = new Map<string, Promise<any>>();
const CACHE_TTL = 60000; // 60 seconds
let cacheGeneration = 0;
export function apiErrorMessage(data: any): string {
  if (typeof data?.detail === 'string') return data.detail;
  if (Array.isArray(data?.detail)) {
    return data.detail.map((item: any) => {
      const field = Array.isArray(item.loc) ? item.loc.filter((part: unknown) => part !== 'body').join(' ').replace(/_/g, ' ') : '';
      return `${field ? `${field}: ` : ''}${typeof item.msg === 'string' ? item.msg : 'Check this value.'}`;
    }).join('\n');
  }
  if (typeof data?.detail?.message === 'string') return data.detail.message;
  return typeof data?.message === 'string' ? data.message : 'Unable to complete this request. Please try again.';
}
export function clearApiCache() {
  cacheGeneration++;
  apiCache.clear();
  freshRequests.clear();
}
supabase.auth.onAuthStateChange(() => clearApiCache());

export async function getFreshAccessToken(forceRefresh = false): Promise<string | undefined> {
  const { data: { session } } = await supabase.auth.getSession();
  const expiresAtMs = session?.expires_at ? session.expires_at * 1000 : 0;
  const isExpiringSoon = !session?.access_token || (expiresAtMs > 0 && expiresAtMs < Date.now() + 30_000);

  if (forceRefresh || isExpiringSoon) {
    const { data } = await supabase.auth.refreshSession();
    if (data?.session?.access_token) {
      return data.session.access_token;
    }
  }
  return session?.access_token;
}

async function executeFetch(endpoint: string, options: RequestInit, hasRetriedAuth = false, expectedUserId?: string): Promise<any> {
  const { data: { session: initialSession } } = await supabase.auth.getSession();
  const owner = expectedUserId || initialSession?.user.id;
  if (!owner || initialSession?.user.id !== owner) throw new Error('Your account changed. Please retry this action.');
  const token = await getFreshAccessToken(hasRetriedAuth);
  const { data: { session: activeSession } } = await supabase.auth.getSession();
  if (!token || activeSession?.user.id !== owner) throw new Error('Your account changed. Please retry this action.');

  const headers = {
    'Content-Type': 'application/json',
    ...(token ? { 'Authorization': `Bearer ${token}` } : {}),
    ...options.headers,
  };

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 35000);

  try {
    const response = await fetch(`${getApiUrl()}${endpoint}`, {
      ...options,
      headers,
      signal: controller.signal,
    });

    clearTimeout(timeoutId);

    if (response.status === 401 && !hasRetriedAuth) {
      return executeFetch(endpoint, options, true, owner);
    }

    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      throw new Error(apiErrorMessage(errorData));
    }

    const data = await response.json();
    const { data: { session: completedSession } } = await supabase.auth.getSession();
    if (completedSession?.user.id !== owner) throw new Error('Your account changed. Please retry this action.');
    return data;
  } catch (err: any) {
    clearTimeout(timeoutId);
    throw normalizeFetchError(err);
  }
}

async function fetchWithAuth(endpoint: string, options: RequestInit = {}) {
  // Resolve identity before consulting cached data, including in-flight requests.
  const { data: { session } } = await supabase.auth.getSession();
  if (!session) throw new Error('Please sign in again.');
  const key = `${session.user.id}:${endpoint}`;
  const generation = cacheGeneration;
  const method = (options.method || 'GET').toUpperCase();

  // On mutation (POST, PATCH, DELETE, PUT), invalidate matching resource cache instead of wiping everything
  if (method !== 'GET') {
    clearApiCache();
    try { return await executeFetch(endpoint, options, false, session.user.id); }
    finally { clearApiCache(); }
  }

  // Handle GET requests with cache
  const cached = apiCache.get(key);
  if (cached && Date.now() - cached.timestamp < CACHE_TTL) {
    if (!cached.promise && cached.data !== undefined) {
      return cached.data; // Return instantly, no buffering
    }
    if (cached.promise) {
      return cached.promise; // Wait for the in-flight request
    }
  }

  // No valid cache, fetch fresh
  const promise = executeFetch(endpoint, options, false, session.user.id).then(data => {
    if (generation === cacheGeneration) {
      if (apiCache.size >= 100) apiCache.clear();
      apiCache.set(key, { data, timestamp: Date.now() });
    }
    return data;
  }).catch(err => {
    apiCache.delete(key);
    throw err;
  });

  apiCache.set(key, { data: null, timestamp: Date.now(), promise });
  return promise;
}

// Coalesce concurrent fresh reads, without retaining completed responses.
async function freshGet(endpoint: string) {
  const { data: { session } } = await supabase.auth.getSession();
  if (!session) throw new Error('Please sign in again.');
  const key = `${session.user.id}:${cacheGeneration}:${endpoint}`;
  const pending = freshRequests.get(key);
  if (pending) return pending;
  const promise = executeFetch(endpoint, {}, false, session.user.id);
  freshRequests.set(key, promise);
  try { return await promise; }
  finally { if (freshRequests.get(key) === promise) freshRequests.delete(key); }
}

export const api = {
  // ----------------------------------------------------------------
  // Projects
  // ----------------------------------------------------------------
  projects: {
    getAll: () => fetchWithAuth('/projects/'),
    create: (data: any) => fetchWithAuth('/projects/', { method: 'POST', body: JSON.stringify(data) }),
    update: (id: string, data: any) => fetchWithAuth(`/projects/${id}`, { method: 'PATCH', body: JSON.stringify(data) }),
    bulkNames: (ids: string[]) => fetchWithAuth('/projects/bulk-names', { method: 'POST', body: JSON.stringify({ ids }) }),
    createMilestone: (projectId: string, data: any) => fetchWithAuth(`/projects/${projectId}/milestones`, { method: 'POST', body: JSON.stringify(data) }),
    updateMilestone: (projectId: string, milestoneId: string, data: any) => fetchWithAuth(`/projects/${projectId}/milestones/${milestoneId}`, { method: 'PATCH', body: JSON.stringify(data) }),
    deleteMilestone: (projectId: string, milestoneId: string) => fetchWithAuth(`/projects/${projectId}/milestones/${milestoneId}`, { method: 'DELETE' }),
    /** Real financial model: committed, actual spend, remaining. */
    financials: (projectId: string) => fetchWithAuth(`/projects/${projectId}/financials`),
    expenses: (projectId: string) => fetchWithAuth(`/projects/${projectId}/expenses`),
    addExpense: (projectId: string, data: any) => fetchWithAuth(`/projects/${projectId}/expenses`, { method: 'POST', body: JSON.stringify(data) }),
  },

  // ----------------------------------------------------------------
  // Materials
  // ----------------------------------------------------------------
  materials: {
    getAll: (projectId?: string) => fetchWithAuth(`/materials/${projectId ? `?project_id=${encodeURIComponent(projectId)}` : ''}`),
    create: (data: any) => fetchWithAuth('/materials/', { method: 'POST', body: JSON.stringify(data) }),
  },

  // ----------------------------------------------------------------
  // Labour / Attendance
  // ----------------------------------------------------------------
  labour: {
    /** Returns records from the canonical `labour` table (manual attendance). */
    getAll: (projectId?: string) => fetchWithAuth(`/labour/${projectId ? `?project_id=${encodeURIComponent(projectId)}` : ''}`),
    create: (data: any) => fetchWithAuth('/labour/', { method: 'POST', body: JSON.stringify(data) }),
    getPayroll: () => fetchWithAuth('/labour/payroll'),
    /** QR scan check-in / check-out via the `attendance` table. */
    scan: (data: { qr_code: string; site_id: string }) => fetchWithAuth('/labour/scan', { method: 'POST', body: JSON.stringify(data) }),
    generateSalary: (data: { start_date: string; end_date: string; site_id: string }) => fetchWithAuth('/labour/salary/generate', { method: 'POST', body: JSON.stringify(data) }),
  },

  // ----------------------------------------------------------------
  // AI / ML Cost Estimator  (replaces the removed estimations.predict)
  // ----------------------------------------------------------------
  ai: {
    /** Main cost prediction — loads the persisted RandomForest model. */
    predictCost: (data: {
      square_footage: number;
      location: string;
      project_type: string;
      quality_tier: string;
    }) => fetchWithAuth('/ai/predict-cost', { method: 'POST', body: JSON.stringify(data) }),
    /** Dashboard insights: feature importance, delay risk, project health. */
    insights: (pmId?: string) => fetchWithAuth(`/ai/insights${pmId ? `?pm_id=${encodeURIComponent(pmId)}` : ''}`),
    /** Model provenance: training date, dataset size, metrics. */
    modelInfo: () => fetchWithAuth('/ai/model-info'),
  },

  // ----------------------------------------------------------------
  // Estimations  (saved estimation records, NOT cost prediction)
  // ----------------------------------------------------------------
  estimations: {
    /** Save a completed estimate to the `estimations` history table. */
    save: (data: any) => fetchWithAuth('/estimations/', { method: 'POST', body: JSON.stringify(data) }),
    getAll: () => fetchWithAuth('/estimations/'),
  },

  // ----------------------------------------------------------------
  // Clients
  // ----------------------------------------------------------------
  clients: {
    getAll: (projectId?: string) => fetchWithAuth(`/clients/${projectId ? `?project_id=${encodeURIComponent(projectId)}` : ''}`),
    create: (data: any) => fetchWithAuth('/clients/', { method: 'POST', body: JSON.stringify(data) }),
    invite: (data: any) => fetchWithAuth('/clients/invite', { method: 'POST', body: JSON.stringify(data) }),
    update: (id: string, data: any) => fetchWithAuth(`/clients/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
    delete: (id: string) => fetchWithAuth(`/clients/${id}`, { method: 'DELETE' }),
  },

  // ----------------------------------------------------------------
  // Purchase Orders
  // ----------------------------------------------------------------
  purchaseOrders: {
    getAll: (projectId?: string) => fetchWithAuth(`/purchase-orders${projectId ? `?project_id=${encodeURIComponent(projectId)}` : ''}`),
    create: (data: any) => fetchWithAuth('/purchase-orders', { method: 'POST', body: JSON.stringify(data) }),
    approve: (id: string, data: any) => fetchWithAuth(`/purchase-orders/${id}/approve`, { method: 'PATCH', body: JSON.stringify(data) }),
    reject: (id: string) => fetchWithAuth(`/purchase-orders/${id}/reject`, { method: 'PATCH' }),
    cancel: (id: string, reason?: string) => fetchWithAuth(`/purchase-orders/${id}/cancel`, { method: 'PATCH', body: JSON.stringify({ reason: reason || null }) }),
    closeShort: (id: string, reason: string) => fetchWithAuth(`/purchase-orders/${id}/close-short`, { method: 'PATCH', body: JSON.stringify({ reason }) }),
    suggest: (id: string, data: any) => fetchWithAuth(`/purchase-orders/${id}/suggest`, { method: 'PATCH', body: JSON.stringify(data) }),
    deliver: (id: string) => fetchWithAuth(`/purchase-orders/${id}/deliver`, { method: 'PATCH' }),
    receive: (id: string) => fetchWithAuth(`/purchase-orders/${id}/receive`, { method: 'PATCH' }),
    checkLate: () => fetchWithAuth(`/purchase-orders/check-late`, { method: 'POST' }),
    uploadInvoice: (id: string, url: string) => fetchWithAuth(`/purchase-orders/${id}/invoice`, { method: 'POST', body: JSON.stringify({ invoice_url: url }) }),
  },

  // ----------------------------------------------------------------
  // Reports
  // ----------------------------------------------------------------
  reports: {
    management: (params?: Record<string, string>) => {
      const query = params ? `?${new URLSearchParams(params).toString()}` : '';
      return executeFetch(`/reports/management${query}`, {});
    },
    projects: () => fetchWithAuth('/reports/projects'),
    materials: () => fetchWithAuth('/reports/materials'),
    payroll: () => fetchWithAuth('/reports/payroll'),
  },

  // ----------------------------------------------------------------
  // Messages (multichannel: client↔pm, client↔admin, client↔site_manager)
  // ----------------------------------------------------------------
  messages: {
    getContacts: (projectId: string) => fetchWithAuth(`/messages/${projectId}/contacts`),
    send: (data: {
      project_id: string;
      sender_id: string;
      receiver_id?: string;
      content: string;
      sender_role?: string;
      receiver_role?: string;
    }) => fetchWithAuth('/messages/', { method: 'POST', body: JSON.stringify(data) }),
    getByProject: (
      projectId: string,
      channel?: { senderRole?: string; receiverRole?: string }
    ) => fetchWithAuth(
      `/messages/${projectId}${channel ? `?sender_role=${channel.senderRole || ''}&receiver_role=${channel.receiverRole || ''}` : ''}`
    ),
    markRead: (messageId: string) => fetchWithAuth(`/messages/${messageId}/read`, { method: 'PATCH' }),
  },

  // ----------------------------------------------------------------
  // Site Reports (site manager daily submissions)
  // ----------------------------------------------------------------
  siteReports: {
    create: (data: any) => fetchWithAuth('/site-reports/', { method: 'POST', body: JSON.stringify(data) }),
    getByProject: (projectId: string, fresh = false) => fresh ? executeFetch(`/site-reports/${projectId}`, {}) : fetchWithAuth(`/site-reports/${projectId}`),
  },

  // ----------------------------------------------------------------
  // Notifications
  // ----------------------------------------------------------------
  notifications: {
    sendEmail: (data: any) => fetchWithAuth('/notifications/email/send', { method: 'POST', body: JSON.stringify(data) }),
    emailHealth: () => fetchWithAuth('/notifications/email/health'),
  },

  // ----------------------------------------------------------------
  // Admin — user management (approve suppliers, role changes, create users)
  // ----------------------------------------------------------------
  admin: {
    getUsers: () => fetchWithAuth('/admin/users'),
    updateRole: (userId: string, role: string) => fetchWithAuth(`/admin/users/${userId}/role`, { method: 'PATCH', body: JSON.stringify({ role }) }),
    approveSupplier: (userId: string) => fetchWithAuth(`/admin/users/${userId}/approve`, { method: 'PATCH' }),
    createUser: (data: { email: string; password: string; full_name: string; role: string }) =>
      fetchWithAuth('/admin/users', { method: 'POST', body: JSON.stringify(data) }),
  },

  // ----------------------------------------------------------------
  // Media / documents
  // ----------------------------------------------------------------
  media: {
    upload: async (formData: FormData) => {
      return api.postFormData('/media/upload', formData);
    },
  },

  /** Raw fetch with auth — use when the above wrappers don't fit a specific call. */
  get: (path: string) => fetchWithAuth(path),
  getFresh: freshGet,
  patch: (path: string, data: any) => fetchWithAuth(path, { method: 'PATCH', body: JSON.stringify(data) }),
  put: (path: string, data: any) => fetchWithAuth(path, { method: 'PUT', body: JSON.stringify(data) }),
  delete: (path: string) => fetchWithAuth(path, { method: 'DELETE' }),
  post: (path: string, data: any) => fetchWithAuth(path, { method: 'POST', body: JSON.stringify(data) }),
  postFormData: async (path: string, formData: FormData) => {
    clearApiCache();
    let { data: { session } } = await supabase.auth.getSession();
    if (!session) throw new Error('Please sign in again.');
    const sendUpload = async (accessToken: string) => {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 35000);
      try {
        return await fetch(`${getApiUrl()}${path}`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${accessToken}` },
          body: formData,
          signal: controller.signal,
        });
      } finally {
        clearTimeout(timeoutId);
      }
    };
    try {
      let response = await sendUpload(session.access_token);
      if (response.status === 401) {
        const refreshed = await supabase.auth.refreshSession();
        const nextToken = refreshed.data.session?.access_token;
        if (nextToken) response = await sendUpload(nextToken);
      }
      if (!response.ok) {
        const errBody = await response.json().catch(() => ({}));
        const detail = typeof errBody?.detail === 'string'
          ? errBody.detail
          : Array.isArray(errBody?.detail)
            ? errBody.detail.map((d: any) => d?.msg || String(d)).join('. ')
            : errBody?.message || `Upload failed (${response.status})`;
        throw new Error(detail);
      }
      return await response.json();
    } finally {
      clearApiCache();
    }
  },
};

