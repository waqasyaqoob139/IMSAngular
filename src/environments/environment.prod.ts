// Angular (this app)  http://HOST:8081
// API                 http://HOST:8079/api
export const environment = {
  production: true,
  apiUrl: `http://${window.location.hostname}:8079/api`
};
