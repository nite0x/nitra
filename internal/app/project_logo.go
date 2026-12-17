package app

import (
	"bytes"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"image/png"
	"os"
	"path/filepath"
)

func (a *App) projectLogoPath(id string) (string, bool) {
	if len(id) != 64 {
		return "", false
	}
	if _, err := hex.DecodeString(id); err != nil {
		return "", false
	}
	return filepath.Join(a.Execution.DataDir, "project-logos", id+".png"), true
}

// Clients rasterize all formats, including SVG. Only serve freshly encoded pixels.
func (a *App) saveProjectLogo(encoded string) (string, error) {
	data, err := base64.StdEncoding.DecodeString(encoded)
	if err != nil || len(data) > 2<<20 {
		return "", errors.New("invalid logo")
	}
	cfg, err := png.DecodeConfig(bytes.NewReader(data))
	if err != nil || cfg.Width > 512 || cfg.Height > 512 {
		return "", errors.New("invalid dimensions")
	}
	img, err := png.Decode(bytes.NewReader(data))
	if err != nil {
		return "", err
	}
	var buf bytes.Buffer
	if err = png.Encode(&buf, img); err != nil {
		return "", err
	}
	id := fmt.Sprintf("%x", sha256.Sum256(buf.Bytes()))
	path, _ := a.projectLogoPath(id)
	if err = os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		return "", err
	}
	tmp, err := os.CreateTemp(filepath.Dir(path), "upload-*")
	if err != nil {
		return "", err
	}
	defer os.Remove(tmp.Name())
	_, err = tmp.Write(buf.Bytes())
	closeErr := tmp.Close()
	if err != nil {
		return "", err
	}
	if closeErr != nil {
		return "", closeErr
	}
	return id, os.Rename(tmp.Name(), path)
}
