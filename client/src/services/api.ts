import axios from 'axios';

export const api = axios.create({
  baseURL: '/api',
  timeout: 30000,
});

api.interceptors.request.use((config) => {
  const token = localStorage.getItem('uae_accounts_token');
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

api.interceptors.response.use(
  (response) => response,
  (error) => {
    if (error.response?.status === 401 && !window.location.pathname.includes('/login')) {
      localStorage.removeItem('uae_accounts_token');
      window.location.href = '/login';
    }
    return Promise.reject(error);
  }
);

export async function openProtectedFile(urlPath: string, downloadName?: string): Promise<void> {
  const response = await api.get(urlPath, { responseType: 'blob' });
  const blobUrl = URL.createObjectURL(response.data);
  if (downloadName) {
    const a = document.createElement('a');
    a.href = blobUrl;
    a.download = downloadName;
    a.click();
  } else {
    window.open(blobUrl, '_blank', 'noopener,noreferrer');
  }
  setTimeout(() => URL.revokeObjectURL(blobUrl), 60000);
}

export function extractErrorMessage(err: unknown): string {
  if (axios.isAxiosError(err)) {
    return (err.response?.data as { error?: string })?.error || err.message;
  }
  if (err instanceof Error) return err.message;
  return 'An unexpected error occurred';
}
