/** An expected failure. Messages are fixed text and never quote file content. */
export class InitError extends Error {
  constructor(code, message) {
    super(message)
    this.code = code
  }
}
