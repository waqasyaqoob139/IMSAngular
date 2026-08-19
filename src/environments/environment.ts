const isLocalhost =
  typeof window !== 'undefined' &&
  (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1');

export const environment = {
  production: false,
  apiUrl: isLocalhost
    ? 'https://localhost:7196/api'
    : 'http://72.9.110.78:8078/api'
};
