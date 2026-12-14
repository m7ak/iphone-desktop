package imagemounter

import (
	"crypto/tls"
	"crypto/x509"
	"net"
	"net/http"
	"os"
	"testing"
	"time"
)

// Run with GS_APPLE_LIVE=1: proves gs.apple.com verifies with Apple's root alone.
func TestGsAppleTLSLive(t *testing.T) {
	if os.Getenv("GS_APPLE_LIVE") == "" {
		t.Skip("set GS_APPLE_LIVE=1")
	}
	conn, err := tls.DialWithDialer(&net.Dialer{Timeout: 15 * time.Second}, "tcp", "gs.apple.com:443", &tls.Config{InsecureSkipVerify: true})
	if err == nil {
		for _, c := range conn.ConnectionState().PeerCertificates {
			t.Logf("server sent: subject=%q issuer=%q", c.Subject.CommonName, c.Issuer.CommonName)
		}
		conn.Close()
	}
	only := x509.NewCertPool()
	c, err := x509.ParseCertificate(appleRootCADER)
	if err != nil {
		t.Fatal(err)
	}
	only.AddCert(c)
	tr := http.DefaultTransport.(*http.Transport).Clone()
	tr.TLSClientConfig = &tls.Config{RootCAs: only}
	h := &http.Client{Transport: tr, Timeout: 30 * time.Second}
	res, err := h.Post("https://gs.apple.com/TSS/controller?action=2", "text/xml", nil)
	if err != nil {
		t.Fatalf("Apple root only: %v", err)
	}
	res.Body.Close()
	t.Logf("Apple root only: TLS OK, HTTP %d", res.StatusCode)
	h.Transport = tssTransport()
	res, err = h.Post("https://gs.apple.com/TSS/controller?action=2", "text/xml", nil)
	if err != nil {
		t.Fatalf("tssTransport: %v", err)
	}
	res.Body.Close()
	t.Logf("tssTransport: TLS OK, HTTP %d", res.StatusCode)
}
