// A service reached over HTTPS with a sign-in you gave Workmate Desk. request() is the template every such connector
// shares: it checks the path, builds the address and headers from what the subclass says about its service, sends
// through Http (time limit, retries when the service is busy), refreshes a sign-in once on a 401 where the service
// can, and turns a refusal into an error carrying the service's status (an automation reads a 4xx as "it didn't
// happen"). Subclasses only describe their service:
//   name                       how the service is called in messages
//   settings()                 the saved sign-in it uses by default
//   isConnected(settings)      whether that sign-in is there
//   baseUrl(settings)          where its API lives
//   authHeaders(settings, renew)  the headers that sign a request (may refresh a token; renew: a 401 asked to)
//   headers(settings)          anything else it always sends
//   errorMessage(body)         its way of saying what went wrong
//   refreshesOn401             true when a 401 should renew the sign-in and try once more
//   read(response)             a service with unusual answers can override how one is read
const ServiceConnector = require('./ServiceConnector');
const Http = require('../util/Http');

class HttpConnector extends ServiceConnector {
  constructor(dependencies) {
    super(dependencies);
    if (new.target === HttpConnector) throw new TypeError('HttpConnector is abstract: extend it');
  }

  get name() { throw new Error(`${this.constructor.name}: name isn't set`); }
  settings() { throw new Error(`${this.constructor.name}: settings() isn't implemented`); }
  isConnected(settings) { return !!settings?.token; }
  baseUrl() { throw new Error(`${this.constructor.name}: baseUrl() isn't implemented`); }
  authHeaders() { throw new Error(`${this.constructor.name}: authHeaders() isn't implemented`); }
  headers() { return {}; }
  errorMessage(body) { return body?.message || body?.error?.message; }
  get refreshesOn401() { return false; }

  async request(apiPath, options = {}, settings = this.settings(), renew = false) {
    if (!this.isConnected(settings)) throw new Error(`${this.name} is not connected`);
    ServiceConnector.checkPath(apiPath, this.name);
    const signing = await this.authHeaders(settings, renew); // first: a refresh can move the service's address
    const response = await Http.send(this.baseUrl(settings) + apiPath, {
      ...options, headers: { Accept: 'application/json', 'Content-Type': 'application/json', ...this.headers(settings), ...options.headers, ...signing },
    }, { name: this.name });
    if (response.status === 401 && this.refreshesOn401 && !renew) return this.request(apiPath, options, settings, true);
    return this.read(response);
  }

  async read(response) {
    if (response.status === 204) return {};
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw Object.assign(new Error(this.errorMessage(body) || `${this.name} API ${response.status}`), { status: response.status });
    return body;
  }
}

module.exports = HttpConnector;
