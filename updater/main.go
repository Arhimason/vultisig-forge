// Command updater installs verified releases next to its executable.
package main

import (
	"archive/zip"
	"bufio"
	"bytes"
	"crypto/ed25519"
	"crypto/sha256"
	"crypto/x509"
	_ "embed"
	"encoding/json"
	"encoding/pem"
	"errors"
	"flag"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"time"
)

//go:embed release.pub
var publicPEM []byte

const releases = "https://github.com/Arhimason/vultisig-forge/releases/"

var pattern = regexp.MustCompile(`^v(0|[1-9][0-9]{0,4})\.(0|[1-9][0-9]{0,4})\.(0|[1-9][0-9]{0,4})-forge\.([1-9][0-9]{0,4})$`)

type release struct {
	Tag, Archive, SHA256 string
}

func version(tag string) ([]int, error) {
	m := pattern.FindStringSubmatch(tag)
	if m == nil {
		return nil, errors.New("invalid Forge tag")
	}
	var result []int
	for _, p := range m[1:] {
		n, err := strconv.ParseUint(p, 10, 16)
		if err != nil {
			return nil, err
		}
		result = append(result, int(n))
	}
	return result, nil
}

func verify(data, sig, key []byte) (release, error) {
	var r release
	block, _ := pem.Decode(key)
	if block == nil {
		return r, errors.New("invalid signing key")
	}
	parsed, err := x509.ParsePKIXPublicKey(block.Bytes)
	if err != nil {
		return r, err
	}
	pub, ok := parsed.(ed25519.PublicKey)
	if !ok || !ed25519.Verify(pub, data, sig) {
		return r, errors.New("invalid release signature")
	}
	if err = json.Unmarshal(data, &r); err != nil {
		return r, err
	}
	if _, err = version(r.Tag); err != nil {
		return r, err
	}
	if r.Archive != "vultisig-forge-"+r.Tag+".zip" || len(r.SHA256) != 64 {
		return r, errors.New("invalid release metadata")
	}
	return r, nil
}

func fetch(url string, limit int64) ([]byte, error) {
	client := http.Client{Timeout: 3 * time.Minute}
	resp, err := client.Get(url)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 || resp.Request.URL.Scheme != "https" {
		return nil, fmt.Errorf("download failed: %s", resp.Status)
	}
	b, err := io.ReadAll(io.LimitReader(resp.Body, limit+1))
	if int64(len(b)) > limit {
		return nil, errors.New("download too large")
	}
	return b, err
}

func installed(dir string) (string, error) {
	info, err := os.Lstat(dir)
	if err != nil {
		return "", err
	}
	if !info.IsDir() {
		return "", errors.New("expected a regular extension directory")
	}
	data, err := os.ReadFile(filepath.Join(dir, "manifest.json"))
	if err != nil {
		return "", err
	}
	var m struct {
		Tag           string `json:"version_name"`
		Name, Version string
	}
	if err = json.Unmarshal(data, &m); err != nil {
		return "", err
	}
	if m.Name != "Vultisig Forge (unofficial)" || m.Version != strings.Replace(strings.TrimPrefix(m.Tag, "v"), "-forge.", ".", 1) {
		return "", errors.New("unrecognized installation")
	}
	_, err = version(m.Tag)
	return m.Tag, err
}

func extract(dir string, archive []byte) error {
	z, err := zip.NewReader(bytes.NewReader(archive), int64(len(archive)))
	if err != nil {
		return err
	}
	remaining := int64(512 << 20)
	for _, f := range z.File {
		name, err := filepath.Localize(f.Name)
		if err != nil || !filepath.IsLocal(name) || !f.Mode().IsRegular() || strings.ContainsAny(f.Name, "\\:") {
			return fmt.Errorf("unsafe archive entry: %q", f.Name)
		}
		dst := filepath.Join(dir, name)
		if err = os.MkdirAll(filepath.Dir(dst), 0755); err != nil {
			return err
		}
		in, err := f.Open()
		if err != nil {
			return err
		}
		out, err := os.OpenFile(dst, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0644)
		if err != nil {
			in.Close()
			return err
		}
		n, err := io.Copy(out, io.LimitReader(in, remaining+1))
		err = errors.Join(err, in.Close(), out.Close())
		if err != nil {
			return err
		}
		remaining -= n
		if remaining < 0 {
			return errors.New("expanded archive too large")
		}
	}
	return nil
}

func install(root, old string, r release, archive []byte) error {
	if fmt.Sprintf("%x", sha256.Sum256(archive)) != r.SHA256 {
		return errors.New("ZIP checksum mismatch")
	}
	stage, err := os.MkdirTemp(root, ".forge-stage-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(stage)
	if err = extract(stage, archive); err != nil {
		return err
	}
	if tag, err := installed(stage); err != nil || tag != r.Tag {
		return errors.New("ZIP manifest mismatch")
	}
	dest := filepath.Join(root, "extension")
	var backup string
	if old != "" {
		if tag, err := installed(dest); err != nil || tag != old {
			return errors.New("installation changed")
		}
		backup = filepath.Join(root, "previous-"+old)
		if _, err = os.Lstat(backup); !os.IsNotExist(err) {
			return errors.New("move existing backup first: " + backup)
		}
		if err = os.Rename(dest, backup); err != nil {
			return err
		}
		fmt.Println("Backup:", backup)
	} else if _, err = os.Lstat(dest); !os.IsNotExist(err) {
		return errors.New("extension folder already exists")
	}
	if err = os.Rename(stage, dest); err != nil {
		if backup != "" {
			return errors.Join(err, os.Rename(backup, dest))
		}
		return err
	}
	return nil
}

func run(check bool, reader *bufio.Reader) error {
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	root := filepath.Dir(exe)
	dest := filepath.Join(root, "extension")
	fmt.Println("Checking signed Vultisig Forge release...")
	data, err := fetch(releases+"latest/download/release.json", 1<<20)
	if err != nil {
		return err
	}
	sig, err := fetch(releases+"latest/download/release.json.sig", ed25519.SignatureSize)
	if err != nil {
		return err
	}
	r, err := verify(data, sig, publicPEM)
	if err != nil {
		return err
	}
	fmt.Println("Verified release:", r.Tag)
	old := ""
	if _, err = os.Lstat(dest); !os.IsNotExist(err) {
		old, err = installed(dest)
		if err != nil {
			return err
		}
		a, _ := version(old)
		b, _ := version(r.Tag)
		if slices.Compare(a, b) >= 0 {
			fmt.Println("Already up to date:", old)
			return nil
		}
	}
	if check {
		return nil
	}
	fmt.Println("Finish all Magic routes and close Chrome. Install in", dest+"?")
	fmt.Print("Type YES to continue: ")
	line, err := reader.ReadString('\n')
	if err != nil || strings.TrimSpace(line) != "YES" {
		return errors.New("cancelled")
	}
	archive, err := fetch(releases+"download/"+r.Tag+"/"+r.Archive, 180<<20)
	if err != nil {
		return err
	}
	if err = install(root, old, r, archive); err != nil {
		return err
	}
	fmt.Println("Installed", r.Tag, "in", dest)
	fmt.Println("Reopen Chrome. First install: Load unpacked in chrome://extensions.")
	return nil
}

func main() {
	check := flag.Bool("check", false, "verify latest release metadata without installing")
	flag.Parse()
	reader := bufio.NewReader(os.Stdin)
	err := run(*check, reader)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
	}
	if runtime.GOOS == "windows" && !*check {
		fmt.Print("Press Enter to close.")
		reader.ReadString('\n')
	}
	if err != nil {
		os.Exit(1)
	}
}
