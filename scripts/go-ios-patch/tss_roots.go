package imagemounter

// Added by iPhone Desktop's build: gs.apple.com (Apple's signing server for
// personalized developer disk images) chains to "Apple Root CA", which is not
// in every trust store (go-ios v1.3.x fails with "x509: certificate signed by
// unknown authority" on many Windows PCs). Keep TLS verification on, but also
// trust Apple's root, embedded at build time from apple.com and checked
// against its published SHA-256 fingerprint.

import (
	"crypto/tls"
	"crypto/x509"
	_ "embed"
	"net/http"
)

//go:embed apple_root_ca.cer
var appleRootCADER []byte

func tssRootPool() *x509.CertPool {
	pool, err := x509.SystemCertPool()
	if err != nil || pool == nil {
		pool = x509.NewCertPool()
	}
	if c, err := x509.ParseCertificate(appleRootCADER); err == nil {
		pool.AddCert(c)
	}
	return pool
}

func tssTransport() http.RoundTripper {
	t := http.DefaultTransport.(*http.Transport).Clone()
	t.TLSClientConfig = &tls.Config{RootCAs: tssRootPool(), MinVersion: tls.VersionTLS12}
	return t
}
