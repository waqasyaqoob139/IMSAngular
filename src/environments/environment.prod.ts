// Angular (this app)  http://HOST:8077
// API                 http://HOST:8078/api
export const environment = {
  production: true,
  apiUrl: `http://${window.location.hostname}:8078/api`
};
