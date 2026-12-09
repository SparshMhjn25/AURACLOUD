package main

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"io"
	"log"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"strings"
	"time"

	"tailscale.com/tsnet"
)

type SendRequest struct {
	Peer    string            `json:"peer"`
	Method  string            `json:"method"`
	Path    string            `json:"path"`
	Headers map[string]string `json:"headers"`
	Body    string            `json:"body"`
}
type SendResponse struct {
	Status  int         `json:"status"`
	Headers http.Header `json:"headers,omitempty"`
	Body    string      `json:"body,omitempty"`
}

func main() {
	host := env("TSNET_HOSTNAME", "auracloud-node")
	stateDir := env("TSNET_DIR", ".auracloud_data/tsnet")
	_ = os.MkdirAll(stateDir, 0700)
	s := &tsnet.Server{Hostname: host, Dir: stateDir, AuthKey: os.Getenv("TAILSCALE_AUTHKEY"), Ephemeral: strings.EqualFold(os.Getenv("TSNET_EPHEMERAL"), "true")}
	defer s.Close()
	client := s.HTTPClient()
	local := http.NewServeMux()
	local.HandleFunc("/status", func(w http.ResponseWriter, r *http.Request) {
		c, cancel := context.WithTimeout(r.Context(), 5*time.Second)
		defer cancel()
		lc, e := s.LocalClient()
		if e != nil {
			http.Error(w, e.Error(), 503)
			return
		}
		st, e := lc.Status(c)
		if e != nil {
			http.Error(w, e.Error(), 503)
			return
		}
		ips := []string{}
		for _, ip := range st.TailscaleIPs {
			ips = append(ips, ip.String())
		}
		name := host
		if st.Self != nil && st.Self.HostName != "" {
			name = strings.TrimSuffix(st.Self.HostName, ".")
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"hostname": name, "tailscale_ips": ips, "mesh_enabled": true, "status": "connected"})
	})
	local.HandleFunc("/peers", func(w http.ResponseWriter, r *http.Request) {
		c, cancel := context.WithTimeout(r.Context(), 5*time.Second)
		defer cancel()
		lc, e := s.LocalClient()
		if e != nil {
			http.Error(w, e.Error(), 503)
			return
		}
		st, e := lc.Status(c)
		if e != nil {
			http.Error(w, e.Error(), 503)
			return
		}
		peers := []string{}
		for _, p := range st.Peer {
			if p != nil && p.Online {
				for _, ip := range p.TailscaleIPs {
					if ip.Is4() {
						peers = append(peers, ip.String())
						break
					}
				}
			}
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"peers": peers})
	})
	local.HandleFunc("/send", func(w http.ResponseWriter, r *http.Request) {
		var in SendRequest
		if e := json.NewDecoder(http.MaxBytesReader(w, r.Body, 5<<20)).Decode(&in); e != nil {
			http.Error(w, "invalid request", 400)
			return
		}
		ip := net.ParseIP(in.Peer)
		if ip == nil || ip.To4() == nil || !strings.HasPrefix(in.Path, "/") {
			http.Error(w, "invalid peer or path", 400)
			return
		}
		body, e := base64.StdEncoding.DecodeString(in.Body)
		if e != nil {
			http.Error(w, "invalid body encoding", 400)
			return
		}
		method := in.Method
		if method == "" {
			method = http.MethodGet
		}
		req, e := http.NewRequestWithContext(r.Context(), method, "http://"+net.JoinHostPort(ip.String(), env("TSNET_MESH_PORT", "9000"))+in.Path, strings.NewReader(string(body)))
		if e != nil {
			http.Error(w, e.Error(), 400)
			return
		}
		for k, v := range in.Headers {
			req.Header.Set(k, v)
		}
		resp, e := client.Do(req)
		if e != nil {
			http.Error(w, e.Error(), 502)
			return
		}
		defer resp.Body.Close()
		b, e := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
		if e != nil {
			http.Error(w, "read peer response", 502)
			return
		}
		_ = json.NewEncoder(w).Encode(SendResponse{Status: resp.StatusCode, Headers: resp.Header, Body: base64.StdEncoding.EncodeToString(b)})
	})
	controlAddr := env("TSNET_CONTROL_ADDR", "127.0.0.1:8765")
	go func() {
		log.Printf("tsnet localhost control listening at %s", controlAddr)
		if e := http.ListenAndServe(controlAddr, local); e != nil {
			log.Fatal(e)
		}
	}()
	target, _ := url.Parse("http://127.0.0.1:" + env("PORT", "8080"))
	proxy := httputil.NewSingleHostReverseProxy(target)
	proxy.ErrorHandler = func(w http.ResponseWriter, r *http.Request, e error) {
		http.Error(w, "AuraCloud application unavailable", 502)
	}
	port := env("TSNET_MESH_PORT", "9000")
	ln, e := s.Listen("tcp", ":"+port)
	if e != nil {
		log.Fatal(e)
	}
	log.Printf("tsnet mesh transport listening on %s (forwarding to Express)", ln.Addr())
	if e = http.Serve(ln, proxy); e != nil {
		log.Fatal(e)
	}
}
func env(k, def string) string {
	if v := os.Getenv(k); v != "" {
		return v
	}
	return def
}
