export class ValidationError extends Error {
  constructor(message, details = null) {
    super(message);
    this.name = 'ValidationError';
    this.statusCode = 400;
    this.details = details;
  }
}

export class UpstreamError extends Error {
  constructor(message, details = null) {
    super(message);
    this.name = 'UpstreamError';
    this.statusCode = 502;
    this.details = details;
  }
}
