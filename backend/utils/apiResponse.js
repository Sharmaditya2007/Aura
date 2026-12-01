/**
 * Build a standardized success response payload.
 * @param {*} data - Payload returned to the client.
 * @param {string} [message='Operation successful'] - Human-readable status message.
 * @returns {{success: boolean, message: string, data: *, timestamp: string}}
 */
function success(data, message = 'Operation successful') {
  return {
    success: true,
    message,
    data,
    timestamp: new Date().toISOString()
  };
}

/**
 * Build a standardized error response payload.
 * @param {number} status - HTTP status code.
 * @param {string} errorName - Short error category name.
 * @param {string} message - Human-readable error description.
 * @param {Object|null} [fieldErrors=null] - Optional per-field validation errors.
 * @returns {{success: boolean, status: number, error: string, message: string, timestamp: string, fieldErrors?: Object}}
 */
function error(status, errorName, message, fieldErrors = null) {
  const resp = {
    success: false,
    status,
    error: errorName,
    message,
    timestamp: new Date().toISOString()
  };
  if (fieldErrors) {
    resp.fieldErrors = fieldErrors;
  }
  return resp;
}

module.exports = {
  success,
  error
};
