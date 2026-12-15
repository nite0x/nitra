package session

import (
	"fmt"

	"strings"

	"github.com/nite0x/nitra/internal/codex"
)

// Send only label and reference fields to the composer. Server configurations,
// connection URLs, tool schemas and credentials never belong in this response.
type composerReference struct {
	Resource *mcpResource `json:"resource,omitempty"`
	Name     string       `json:"name"`
	Detail   string       `json:"detail"`
	Text     string       `json:"text"`
}

func pluginReferences(c codex.SessionClient, methods map[string]bool, params map[string]any) ([]composerReference, error) {
	method := "plugin/installed"
	if !methods[method] {
		method = "plugin/list"
	}
	if !methods[method] {
		return nil, fmt.Errorf("当前环境不支持插件发现")
	}
	var result struct {
		Marketplaces []struct {
			Name    string
			Plugins []struct {
				ID, Name, Availability string
				Installed, Enabled     bool
			}
		}
	}
	if err := c.Call(method, params, &result); err != nil {
		return nil, err
	}
	out := []composerReference{}
	seen := map[string]bool{}
	for _, market := range result.Marketplaces {
		for _, p := range market.Plugins {
			if !p.Installed || !p.Enabled || p.Availability != "" && p.Availability != "AVAILABLE" || p.ID == "" || seen[p.ID] || p.Name == "" || strings.ContainsAny(p.Name+p.ID, "[]()\r\n") {
				continue
			}
			seen[p.ID] = true
			out = append(out, composerReference{Name: p.Name, Detail: market.Name, Text: "[@" + p.Name + "](plugin://" + p.ID + ")"})
		}
	}
	return out, nil
}

func mcpReferences(c codex.SessionClient, session string) ([]composerReference, error) {
	params := map[string]any{"limit": 50}
	if session != "" {
		params["threadId"] = session
	}
	out := []composerReference{}
	seen := map[string]bool{}
	for page := 0; page < 20; page++ {
		var result struct {
			NextCursor string
			Data       []struct {
				Name, RuntimeStatus, EnvironmentID string
				Resources                          []struct{ Name, URI string }
				ResourceTemplates                  []struct{ Name, URITemplate string }
			}
		}
		if err := c.Call("mcpServerStatus/list", params, &result); err != nil {
			// A read-only connection cannot resume an unloaded conversation. Query
			// that same execution environment's inventory without acquiring a writer.
			if page == 0 && session != "" && strings.Contains(strings.ToLower(err.Error()), "thread not found") {
				return mcpReferences(c, "")
			}
			return nil, err
		}
		for _, server := range result.Data {
			if server.Name == "" || server.RuntimeStatus != "" && server.RuntimeStatus != "connected" {
				continue
			}
			add := func(name, uri string, template bool) {
				if name == "" || uri == "" || strings.ContainsAny(server.Name+uri, "\r\n`") {
					return
				}
				resource := newMCPResource(session, server.Name, server.EnvironmentID, uri, template)
				if resource == nil || seen[resource.ID] {
					return
				}
				seen[resource.ID] = true
				label := server.Name
				if server.EnvironmentID != "" {
					label += " (" + server.EnvironmentID + ")"
				}
				out = append(out, composerReference{Name: name, Detail: label + " · " + uri, Text: resource.reference(uri), Resource: resource})
			}
			for _, resource := range server.Resources {
				add(resource.Name, resource.URI, false)
			}
			for _, template := range server.ResourceTemplates {
				add(template.Name, template.URITemplate, true)
			}
		}
		if result.NextCursor == "" || params["cursor"] == result.NextCursor {
			break
		}
		params["cursor"] = result.NextCursor
	}
	return out, nil
}
