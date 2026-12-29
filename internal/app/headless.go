package app

import (
	"bytes"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"time"

	"github.com/nite0x/nitra/internal/httpx"
)

type serverOptions struct {
	Data         string `json:"data"`
	Root         string `json:"root"`
	Host         string `json:"host"`
	Port         int    `json:"port"`
	PublicOrigin string `json:"public_origin"`
	ReadOnly     bool   `json:"read_only_sessions"`
}

// Parse the config into defaults first. Only explicitly supplied flags override it.
func serverFlags(command string, args []string, data, root string) (serverOptions, string, bool, error) {
	opts := serverOptions{Host: "127.0.0.1", Port: 8765, Data: data, Root: root}
	flags := flag.NewFlagSet("nitra "+command, flag.ContinueOnError)
	config := flags.String("config", "", "JSON configuration file")
	flags.StringVar(&opts.Data, "data", data, "Core data directory")
	var argument string
	var force bool
	switch command {
	case "serve":
		flags.StringVar(&opts.Root, "root", root, "parent for new worktrees")
		flags.StringVar(&opts.Host, "host", opts.Host, "Web host (127.0.0.1 only)")
		flags.IntVar(&opts.Port, "port", opts.Port, "Web port")
		flags.StringVar(&opts.PublicOrigin, "public-origin", "", "exact HTTPS origin of a local reverse proxy")
		flags.BoolVar(&opts.ReadOnly, "read-only-sessions", false, "disable agent chat")
	case "register":
		flags.StringVar(&argument, "path", "", "local Git working directory")
	case "revoke":
		flags.StringVar(&argument, "device", "", "device ID or * for all")
	case "stop":
		flags.BoolVar(&force, "force", false, "interrupt active agents")
	}
	if err := flags.Parse(args); err != nil {
		return opts, "", false, err
	}
	if flags.NArg() != 0 {
		return opts, "", false, fmt.Errorf("unexpected argument %q", flags.Arg(0))
	}
	if *config != "" {
		f, err := os.Open(*config)
		if err != nil {
			return opts, "", false, err
		}
		defer f.Close()
		decoder := json.NewDecoder(f)
		decoder.DisallowUnknownFields()
		if err := decoder.Decode(&opts); err != nil {
			return opts, "", false, err
		}
		if decoder.Decode(new(any)) != io.EOF {
			return opts, "", false, errors.New("expected one JSON config object")
		}
		if err := flags.Parse(args); err != nil {
			return opts, "", false, err
		}
	}
	if opts.Data == "" || opts.Root == "" {
		return opts, "", false, errors.New("data and root must not be empty")
	}
	if command == "serve" && opts.Host != "127.0.0.1" {
		return opts, "", false, errors.New("only 127.0.0.1 is supported; use a local HTTPS reverse proxy with --public-origin")
	}
	if command == "revoke" && argument == "" {
		return opts, "", false, errors.New("specify --device ID or --device '*'")
	}
	if command == "register" {
		if argument == "" {
			return opts, "", false, errors.New("specify --path to a Git working directory")
		}
		var err error
		argument, err = filepath.Abs(argument)
		if err != nil {
			return opts, "", false, err
		}
	}
	absolute, err := filepath.Abs(opts.Data)
	opts.Data = absolute
	return opts, argument, force, err
}

func (a *App) pairHandler(w http.ResponseWriter, r *http.Request) {
	if a.browser == nil {
		httpx.WriteError(w, 403, "pair on the local Core")
		return
	}
	code, err := a.browser.pair()
	if err != nil {
		httpx.WriteError(w, 409, err.Error())
		return
	}
	httpx.WriteJSON(w, 200, map[string]string{"code": code})
}

func coreCommand(command, data, argument string, force bool) error {
	info, err := readDesktopService(data)
	if err != nil {
		return fmt.Errorf("cannot reach Core in %s: %w", data, err)
	}
	if command == "status" {
		info.Token = ""
		return json.NewEncoder(os.Stdout).Encode(info)
	}
	if err := compatibleDesktopService(info, data, "", false); err != nil {
		return err
	}
	if command == "stop" {
		return stopConnectedService(data, info, false, force)
	}
	method, path := http.MethodGet, "/api/settings/browser-access"
	var body []byte
	switch command {
	case "register":
		method, path = http.MethodPost, "/api/projects"
		body, _ = json.Marshal(map[string]string{"path": argument})
	case "pair":
		method, path = http.MethodPost, "/api/service/pair"
	case "revoke":
		method = http.MethodPut
		body, _ = json.Marshal(map[string]string{"revoke": argument})
	}
	req, err := http.NewRequest(method, info.URL+path, bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("X-CSRF-Token", info.Token)
	req.Header.Set("Content-Type", "application/json")
	client := desktopHTTPClient(5 * time.Second)
	defer client.CloseIdleConnections()
	res, err := client.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	var result struct {
		ID      string
		Code    string
		Devices json.RawMessage
		Error   string
	}
	if err := json.NewDecoder(io.LimitReader(res.Body, 1<<20)).Decode(&result); err != nil {
		return err
	}
	if command == "register" && res.StatusCode == 201 {
		fmt.Println(result.ID)
		return nil
	}
	if res.StatusCode != 200 {
		return fmt.Errorf("%s: %s", res.Status, result.Error)
	}
	if command == "pair" {
		fmt.Println(result.Code)
		return nil
	}
	return json.NewEncoder(os.Stdout).Encode(result.Devices)
}
