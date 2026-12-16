export class ApiError extends Error {
  status: number;
  code: string;
  retryAfter?: number;

  constructor(status: number, code: string, message: string, retryAfter?: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.retryAfter = retryAfter;
  }
}

export const invalidInput = (message = 'Please check the supplied values.') => new ApiError(400, 'invalid_input', message);
export const notFound = () => new ApiError(404, 'not_found', 'This garage or record is not available.');
