export class AppError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly detail: string,
  ) {
    super(detail);
    this.name = 'AppError';
  }
}