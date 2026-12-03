import axios from 'axios';

const API_BASE_URL = import.meta.env.VITE_API_URL || 'http://localhost:3000/api';

const api = axios.create({
  baseURL: API_BASE_URL,
  headers: {
    'Content-Type': 'application/json',
  },
  timeout: 30000, // 30 detik untuk mengantisipasi cold-start Neon & AI responses
});

// Request Interceptor: Selalu sematkan Token JWT jika tersedia
api.interceptors.request.use(
  (config) => {
    const token = localStorage.getItem('dailyflow_token');
    if (token) {
      config.headers.Authorization = `Bearer ${token}`;
    }
    return config;
  },
  (error) => Promise.reject(error)
);

// Response Interceptor: Tangani error global seperti token expired
api.interceptors.response.use(
  (response) => response,
  (error) => {
    const reqUrl = error.config?.url || '';
    const errCode = error.response?.data?.code || '';
    const isUpstreamAiError = errCode.startsWith('OPENAI_');

    if (error.response && error.response.status === 401 && !isUpstreamAiError && !reqUrl.includes('/auth/login')) {
      // Hapus token lokal jika kedaluwarsa atau tidak valid
      localStorage.removeItem('dailyflow_token');
      localStorage.removeItem('dailyflow_user');
      // Redirect ke login hanya jika bukan di rute login/register
      if (
        !window.location.pathname.includes('/login') &&
        !window.location.pathname.includes('/register')
      ) {
        window.location.href = '/login';
      }
    }
    return Promise.reject(error);
  }
);

// =========================================================================
// API SERVICES
// =========================================================================

export const authAPI = {
  register: (data) => api.post('/auth/register', data),
  login: (data) => api.post('/auth/login', data),
  getMe: () => api.get('/auth/me'),
  updateProfile: (data) => api.put('/auth/profile', data),
  changePassword: (data) => api.put('/auth/password', data),
  getStats: () => api.get('/auth/stats'),
};

export const tasksAPI = {
  getAll: (params) => api.get('/tasks', { params }),
  getById: (id) => api.get(`/tasks/${id}`),
  create: (data) => api.post('/tasks', data),
  update: (id, data) => api.patch(`/tasks/${id}`, data),
  delete: (id) => api.delete(`/tasks/${id}`),
};

export const notesAPI = {
  getAll: (params) => api.get('/notes', { params }),
  getById: (id) => api.get(`/notes/${id}`),
  create: (data) => api.post('/notes', data),
  update: (id, data) => api.patch(`/notes/${id}`, data),
  delete: (id) => api.delete(`/notes/${id}`),
};

export const habitsAPI = {
  getAll: () => api.get('/habits'),
  getById: (id) => api.get(`/habits/${id}`),
  create: (data) => api.post('/habits', data),
  update: (id, data) => api.patch(`/habits/${id}`, data),
  delete: (id) => api.delete(`/habits/${id}`),
  checkIn: (id, data) => api.post(`/habits/${id}/check-ins`, data),
  getHistory: (id, params) => api.get(`/habits/${id}/history`, { params }),
  getStatistics: () => api.get('/habits/statistics'),
};

export const remindersAPI = {
  getAll: (params) => api.get('/reminders', { params }),
  getById: (id) => api.get(`/reminders/${id}`),
  create: (data) => api.post('/reminders', data),
  update: (id, data) => api.patch(`/reminders/${id}`, data),
  delete: (id) => api.delete(`/reminders/${id}`),
};

export const dashboardAPI = {
  getData: () => api.get('/dashboard'),
};

export const aiAPI = {
  chat: (data) => api.post('/ai/chat', data, { timeout: 35000 }),
  getConversations: () => api.get('/ai/conversations'),
  getConversationById: (id) => api.get(`/ai/conversations/${id}`),
  deleteConversation: (id) => api.delete(`/ai/conversations/${id}`),
  getQuota: () => api.get('/ai/quota'),
  getStatus: () => api.get('/ai/status'),
  planSmartTasks: (data) => api.post('/ai/planner/suggest', data, { timeout: 35000 }),
  assistNotes: (data) => api.post('/ai/notes/assist', data, { timeout: 35000 }),
  getProposals: (params) => api.get('/ai/proposals', { params }),
  getProposalById: (id) => api.get(`/ai/proposals/${id}`),
  approveProposal: (id) => api.post(`/ai/proposals/${id}/approve`),
  rejectProposal: (id) => api.post(`/ai/proposals/${id}/reject`),
};

export default api;

