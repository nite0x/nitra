package session

import (
	"crypto/sha256"
	"encoding/base64"
	"fmt"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/yosida95/uritemplate/v3"
	"github.com/nite0x/nitra/internal/codex"
	"github.com/nite0x/nitra/internal/httpx"
)

type mcpResource struct {
	ID                                string   `json:"id"`
	Variables                         []string `json:"variables,omitempty"`
	session, server, environment, uri string
	template                          *uritemplate.Template
}

func newMCPResource(session, server, environment, uri string, template bool) *mcpResource {
	r := &mcpResource{session: session, server: server, environment: environment, uri: uri}
	if template {
		parsed, err := uritemplate.New(uri)
		if err != nil {
			return nil
		}
		r.template = parsed
		for _, name := range parsed.Varnames() {
			if !slices.Contains(r.Variables, name) {
				r.Variables = append(r.Variables, name)
			}
		}
	}
	if _, err := r.expand(nil); err != nil {
		return nil
	}
	identity := fmt.Sprintf("%q:%q:%q:%q:%t", session, server, environment, uri, template)
	r.ID = fmt.Sprintf("%x", sha256.Sum256([]byte(identity)))
	return r
}

func (r *mcpResource) expand(args map[string]string) (string, error) {
	values := uritemplate.Values{}
	for key, value := range args {
		if !slices.Contains(r.Variables, key) {
			return "", fmt.Errorf("未知模板参数")
		}
		if value != "" {
			values[key] = uritemplate.String(value)
		}
	}
	uri := r.uri
	if r.template != nil {
		var err error
		uri, err = r.template.Expand(values)
		if err != nil {
			return "", err
		}
	}
	parsed, err := url.Parse(uri)
	if err != nil || parsed.User != nil || parsed.Scheme == "" || strings.ContainsAny(uri, "\r\n`") {
		return "", fmt.Errorf("无效的资源 URI")
	}
	return uri, nil
}

func (r *mcpResource) reference(uri string) string { return "MCP `" + r.server + "` · `" + uri + "`" }

type previewPart struct {
	ID    int     `json:"id"`
	MIME  string  `json:"mime"`
	Text  *string `json:"text,omitempty"`
	Image string  `json:"image,omitempty"`
	Bytes int     `json:"bytes"`
}
type resourcePreview struct {
	Quote     string        `json:"quote"`
	Reference string        `json:"reference"`
	Parts     []previewPart `json:"parts"`
	Truncated bool          `json:"truncated"`
}

func (r *mcpResource) read(c codex.SessionClient, uri string) (resourcePreview, error) {
	params := map[string]any{"server": r.server, "uri": uri}
	if r.session != "" {
		params["threadId"] = r.session
	}
	if r.environment != "" {
		params["environmentId"] = r.environment
	}
	var result struct {
		Contents []struct {
			Text           *string
			Blob, MimeType string
		}
	}
	var preview resourcePreview
	if err := c.Call("mcpServer/resource/read", params, &result); err != nil {
		return preview, err
	}
	preview.Reference = r.reference(uri)
	var quoted []string
	remaining := 16 << 10
	images := 2 << 20
	for i, content := range result.Contents {
		if i == 16 {
			preview.Truncated = true
			break
		}
		part := previewPart{ID: i, MIME: content.MimeType}
		if content.Text != nil {
			text := *content.Text
			part.Bytes = len(text)
			if len(text) > remaining {
				text = text[:remaining]
				for len(text) > 0 && !utf8.ValidString(text) {
					text = text[:len(text)-1]
				}
				preview.Truncated = true
			}
			remaining -= len(text)
			part.Text = &text
			if text != "" {
				quoted = append(quoted, strings.ReplaceAll(strings.ReplaceAll(text, "\r\n", "\n"), "\r", "\n"))
			}
		} else {
			data, err := base64.StdEncoding.DecodeString(content.Blob)
			if err != nil {
				return preview, err
			}
			part.Bytes = len(data)
			if len(data) <= images {
				mime := http.DetectContentType(data)
				switch mime {
				case "image/png", "image/jpeg", "image/webp", "image/gif":
					part.Image = "data:" + mime + ";base64," + content.Blob
					images -= len(data)
				}
			}
		}
		preview.Parts = append(preview.Parts, part)
	}
	if len(preview.Parts) == 0 {
		return preview, fmt.Errorf("资源没有返回内容")
	}
	if len(quoted) > 0 {
		preview.Quote = "\n> " + preview.Reference + "\n> " + strings.ReplaceAll(strings.Join(quoted, "\n\n"), "\n", "\n> ") + "\n"
	}
	return preview, nil
}

// Re-resolve the advertised registration on this connection. An arbitrary URI
// supplied by a browser must never become an MCP resource request.
func readComposerResource(w http.ResponseWriter, r *http.Request, c codex.SessionClient, session string) {
	var input struct {
		ID     string            `json:"id"`
		Values map[string]string `json:"values"`
	}
	if !httpx.DecodeLimit(w, r, &input, 16384) {
		return
	}
	refs, err := mcpReferences(c, session)
	if err != nil {
		httpx.WriteError(w, 503, "无法读取引用列表")
		return
	}
	for _, ref := range refs {
		resource := ref.Resource
		if resource == nil || resource.ID != input.ID {
			continue
		}
		uri, err := resource.expand(input.Values)
		if err != nil {
			httpx.WriteError(w, 400, "请检查 URI 模板参数")
			return
		}
		preview, err := resource.read(c, uri)
		if err != nil {
			httpx.WriteError(w, 502, "MCP 资源读取失败，请检查参数和连接后重试")
			return
		}
		httpx.WriteJSON(w, 200, preview)
		return
	}
	httpx.WriteError(w, 409, "资源已变更，请重新选择")
}
