export class AppError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly detail: string | Record<string, unknown> | string[],
  ) {
    super(typeof detail === 'string' ? detail : JSON.stringify(detail));
    this.name = 'AppError';
  }
}