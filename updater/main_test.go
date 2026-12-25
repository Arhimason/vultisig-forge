package main

import (
	"archive/zip"
	"bytes"
	"crypto/ed25519"
	"crypto/sha256"
	"crypto/x509"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"testing"
)

func fixture(t *testing.T, n int) (release, []byte) {
	t.Helper()
	tag := fmt.Sprintf("v1.0.81-forge.%d", n)
	var b bytes.Buffer
	z := zip.NewWriter(&b)
	f, err := z.Create("manifest.json")
	if err != nil {
		t.Fatal(err)
	}
	fmt.Fprintf(f, `{"name":"Vultisig Forge (unofficial)","version":"1.0.81.%d","version_name":%q}`, n, tag)
	if err = z.Close(); err != nil {
		t.Fatal(err)
	}
	return release{tag, "vultisig-forge-" + tag + ".zip", fmt.Sprintf("%x", sha256.Sum256(b.Bytes()))}, b.Bytes()
}

func TestSignature(t *testing.T) {
	r, _ := fixture(t, 1)
	data, _ := json.Marshal(r)
	pub, priv, _ := ed25519.GenerateKey(nil)
	der, _ := x509.MarshalPKIXPublicKey(pub)
	key := pem.EncodeToMemory(&pem.Block{Type: "PUBLIC KEY", Bytes: der})
	sig := ed25519.Sign(priv, data)
	if got, err := verify(data, sig, key); err != nil || got != r {
		t.Fatal(got, err)
	}
	data[2] ^= 1
	if _, err := verify(data, sig, key); err == nil {
		t.Fatal("tampered metadata")
	}
}

func TestInstall(t *testing.T) {
	root := t.TempDir()
	first, one := fixture(t, 1)
	next, two := fixture(t, 10)
	if err := install(root, "", first, one); err != nil {
		t.Fatal(err)
	}
	if err := install(root, "", next, two); err == nil {
		t.Fatal("overwrote existing directory")
	}
	if err := install(root, first.Tag, next, one); err == nil {
		t.Fatal("wrong checksum")
	}
	if err := install(root, first.Tag, next, two); err != nil {
		t.Fatal(err)
	}
	for dir, tag := range map[string]string{"extension": next.Tag, "previous-" + first.Tag: first.Tag} {
		if got, err := installed(filepath.Join(root, dir)); err != nil || got != tag {
			t.Fatal(got, err)
		}
	}
}

func TestAutomaticUpdate(t *testing.T) {
	first, one := fixture(t, 1)
	next, two := fixture(t, 10)
	root := t.TempDir()
	dest := filepath.Join(root, "extension")
	noDownload := func(url string, _ int64) ([]byte, error) {
		t.Fatalf("unexpected download: %s", url)
		return nil, nil
	}
	apply := func(r release, data []byte) {
		t.Helper()
		err := update(root, r, false, func(url string, _ int64) ([]byte, error) {
			if url != releases+"download/"+r.Tag+"/"+r.Archive {
				t.Fatalf("unexpected URL: %s", url)
			}
			return data, nil
		})
		if err != nil {
			t.Fatal(err)
		}
		if got, err := installed(dest); err != nil || got != r.Tag {
			t.Fatal(got, err)
		}
	}
	if err := update(root, first, true, noDownload); err != nil {
		t.Fatal(err)
	}
	apply(first, one)
	if err := update(root, next, true, noDownload); err != nil {
		t.Fatal(err)
	}
	apply(next, two)
	for _, r := range []release{next, first} {
		if err := update(root, r, false, noDownload); err != nil {
			t.Fatal(err)
		}
	}
	if got, err := installed(filepath.Join(root, "previous-"+first.Tag)); err != nil || got != first.Tag {
		t.Fatal(got, err)
	}
}

func TestPaths(t *testing.T) {
	for _, name := range []string{"../escape", "/file", "C:\\file", "a/../../x", "dir\\file"} {
		var buf bytes.Buffer
		z := zip.NewWriter(&buf)
		z.Create(name)
		z.Close()
		if extract(t.TempDir(), buf.Bytes()) == nil {
			t.Fatal(name)
		}
	}
}

func TestOrder(t *testing.T) {
	a, _ := version("v1.0.81-forge.9")
	b, _ := version("v1.0.81-forge.10")
	c, _ := version("v1.0.82-forge.1")
	if slices.Compare(a, b) >= 0 || slices.Compare(b, c) >= 0 {
		t.Fatal("version order")
	}
	for _, tag := range []string{"v1.0.81", "v1.0.81-forge.65536", "v1.0.81-forge.0", "v1.0.81-forge.1/.."} {
		if _, err := version(tag); err == nil {
			t.Fatal(tag)
		}
	}
}

func TestReleaseArchive(t *testing.T) {
	dir := os.Getenv("FORGE_TEST_RELEASE")
	if dir == "" {
		t.Skip("requires packaged release")
	}
	read := func(name string) []byte {
		data, err := os.ReadFile(filepath.Join(dir, name))
		if err != nil {
			t.Fatal(err)
		}
		return data
	}
	r, err := verify(read("release.json"), read("release.json.sig"), publicPEM)
	if err != nil {
		t.Fatal(err)
	}
	if err = install(t.TempDir(), "", r, read(r.Archive)); err != nil {
		t.Fatal(err)
	}
}
