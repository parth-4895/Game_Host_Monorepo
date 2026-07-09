This is the structure of a response
{
// The parsed response body — this is what you care about most
data: { /_ whatever JSON the server returned _/ },

// HTTP status code
status: 200,

// Status text
statusText: 'OK',

// Response headers (lowercase keys)
headers: {
'content-type': 'application/json',
// ...
},

// The Axios config that was used for the request
config: { /_ url, method, headers, etc. _/ },

// The underlying XMLHttpRequest or Node http.ClientRequest
request: { /_ ... _/ }
}
