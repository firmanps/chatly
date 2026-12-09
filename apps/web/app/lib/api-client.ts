import axios from 'axios';

// Browser requests to the planned same-origin Next.js BFF.
export const apiClient = axios.create({
  baseURL: '/api',
  timeout: 15_000,
});
