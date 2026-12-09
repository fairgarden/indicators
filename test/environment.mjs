// Registered for every test process, beside resolve-next.mjs.
//
// FG_TENANT turns any config with a tenant into a single-tenant one; set in
// the shell that runs the tests, it would change what most of them check.
// The test of it sets it itself.
delete process.env.FG_TENANT
