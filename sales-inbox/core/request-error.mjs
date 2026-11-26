export class RequestError extends Error {
  constructor(status, message, options) {
    super(message, options);
    this.status = status;
    if (options?.code) this.code = options.code;
  }
}
