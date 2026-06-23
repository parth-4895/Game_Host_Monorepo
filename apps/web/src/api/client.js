export async function fetchClient(url, options = {}) {
  // Mock fetch client since we are bypassing the db for now
  // In a real implementation this handles credentials: 'include' and 401 retry logic
  return new Promise((resolve) => setTimeout(resolve, 300));
}
