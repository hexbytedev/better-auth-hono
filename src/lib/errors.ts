/**
 * Error types that carry only what is safe to report. `error-reporting.ts`
 * reads their fields instead of the message of whatever was caught.
 */

/**
 * Another service answered with an HTTP error status. Holds the service,
 * method, path and status; never the request or response body.
 */
export class UpstreamHttpError extends Error {
	readonly service: string;
	readonly method: string;
	readonly path: string;
	readonly status: number;

	constructor(service: string, method: string, path: string, status: number) {
		super(`${service} ${method} ${path} -> HTTP ${status}`);
		this.name = "UpstreamHttpError";
		this.service = service;
		this.method = method;
		this.path = path;
		this.status = status;
	}
}

/**
 * Resend rejected an email. `resendName` is Resend's error name
 * (`validation_error`, `rate_limit_exceeded`, ...), `status` its HTTP status.
 */
export class EmailSendError extends Error {
	readonly emailType: string;
	readonly resendName: string;
	readonly status: number | undefined;

	constructor(
		emailType: string,
		resendError: { name: string; message: string; statusCode?: number | null },
	) {
		super(`Failed to send email: ${resendError.message}`);
		this.name = "EmailSendError";
		this.emailType = emailType;
		this.resendName = resendError.name;
		this.status = resendError.statusCode ?? undefined;
	}
}
