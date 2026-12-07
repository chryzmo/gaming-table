package main

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"slices"
	"strings"
	"text/tabwriter"

	"golang.org/x/term"

	"github.com/chryzmo/gaming-table/internal/auth"
	"github.com/chryzmo/gaming-table/internal/config"
	"github.com/chryzmo/gaming-table/internal/storage"
)

const dmUsage = `Usage: gaming-table dm <command> [arguments]

Manage DM (game master) accounts. There is no web registration; accounts
exist only through these commands.

Commands:
  create <username> [--password-stdin]          Create an account
  list                                          List accounts
  disable <username>                            Disable an account and sign it out everywhere
  enable <username>                             Re-enable a disabled account
  reset-password <username> [--password-stdin]  Set a new password and sign out everywhere

Passwords are prompted for without echo. With --password-stdin the password
is read from the first line of standard input (for scripts). Passwords must
be at least 12 characters.

Usernames: 3-32 characters of a-z, 0-9, '.', '_' and '-'.
`

type cliIO struct {
	stdin          io.Reader
	stdout, stderr io.Writer
}

func runDM(ctx context.Context, cfg config.Config, args []string, cio cliIO) int {
	passwordStdin := slices.Contains(args, "--password-stdin")
	args = slices.DeleteFunc(slices.Clone(args), func(a string) bool { return a == "--password-stdin" })
	if len(args) == 0 || args[0] == "help" || args[0] == "-h" || args[0] == "--help" {
		_, _ = fmt.Fprint(cio.stdout, dmUsage)
		if len(args) == 0 {
			return 2
		}
		return 0
	}
	cmd, rest := args[0], args[1:]
	wantArgs := map[string]int{"create": 1, "list": 0, "disable": 1, "enable": 1, "reset-password": 1}
	n, known := wantArgs[cmd]
	if !known {
		_, _ = fmt.Fprintf(cio.stderr, "unknown dm command %q\n\n%s", cmd, dmUsage)
		return 2
	}
	if len(rest) != n {
		_, _ = fmt.Fprintf(cio.stderr, "dm %s: expected %d argument(s)\n\n%s", cmd, n, dmUsage)
		return 2
	}
	for _, a := range rest {
		if strings.HasPrefix(a, "-") {
			_, _ = fmt.Fprintf(cio.stderr, "dm %s: unknown flag %q\n", cmd, a)
			return 2
		}
	}

	db, err := storage.Open(ctx, cfg.DataDir)
	if err != nil {
		_, _ = fmt.Fprintf(cio.stderr, "open database: %v\n", err)
		return 1
	}
	defer func() { _ = db.Close() }()
	store := auth.NewStore(db)

	if err := dmCommand(ctx, store, cmd, rest, passwordStdin, cio); err != nil {
		_, _ = fmt.Fprintf(cio.stderr, "dm %s: %v\n", cmd, err)
		return 1
	}
	return 0
}

func dmCommand(ctx context.Context, store *auth.Store, cmd string, args []string, passwordStdin bool, cio cliIO) error {
	switch cmd {
	case "create":
		username, err := auth.NormalizeUsername(args[0])
		if err != nil {
			return err
		}
		password, err := readNewPassword(cio, passwordStdin)
		if err != nil {
			return err
		}
		if _, err := store.CreateAccount(ctx, username, password); err != nil {
			return err
		}
		_, _ = fmt.Fprintf(cio.stdout, "Created DM account %q.\n", username)
	case "list":
		accounts, err := store.ListAccounts(ctx)
		if err != nil {
			return err
		}
		if len(accounts) == 0 {
			_, _ = fmt.Fprintln(cio.stdout, "No DM accounts. Create one with: gaming-table dm create <username>")
			return nil
		}
		tw := tabwriter.NewWriter(cio.stdout, 0, 4, 2, ' ', 0)
		_, _ = fmt.Fprintln(tw, "USERNAME\tSTATUS\tCREATED")
		for _, a := range accounts {
			status := "enabled"
			if a.Disabled {
				status = "disabled"
			}
			_, _ = fmt.Fprintf(tw, "%s\t%s\t%s\n", a.Username, status, a.CreatedAt.UTC().Format("2006-01-02 15:04 MST"))
		}
		return tw.Flush()
	case "disable", "enable":
		if err := store.SetDisabled(ctx, args[0], cmd == "disable"); err != nil {
			return err
		}
		if cmd == "disable" {
			_, _ = fmt.Fprintf(cio.stdout, "Disabled %q and signed it out of all browsers.\n", strings.ToLower(args[0]))
		} else {
			_, _ = fmt.Fprintf(cio.stdout, "Enabled %q.\n", strings.ToLower(args[0]))
		}
	case "reset-password":
		password, err := readNewPassword(cio, passwordStdin)
		if err != nil {
			return err
		}
		if err := store.ResetPassword(ctx, args[0], password); err != nil {
			return err
		}
		_, _ = fmt.Fprintf(cio.stdout, "Password reset for %q; it has been signed out of all browsers.\n", strings.ToLower(args[0]))
	}
	return nil
}

// readNewPassword reads a password from the first line of stdin, or prompts
// twice without echo when stdin is a terminal.
func readNewPassword(cio cliIO, fromStdin bool) (string, error) {
	if fromStdin {
		line, err := bufio.NewReader(cio.stdin).ReadString('\n')
		if err != nil && !errors.Is(err, io.EOF) {
			return "", fmt.Errorf("read password: %w", err)
		}
		password := strings.TrimRight(line, "\r\n")
		return password, auth.ValidatePassword(password)
	}
	f, ok := cio.stdin.(*os.File)
	if !ok || !term.IsTerminal(int(f.Fd())) {
		return "", errors.New("standard input is not a terminal; use --password-stdin")
	}
	read := func(prompt string) (string, error) {
		_, _ = fmt.Fprint(cio.stderr, prompt)
		b, err := term.ReadPassword(int(f.Fd()))
		_, _ = fmt.Fprintln(cio.stderr)
		return string(b), err
	}
	password, err := read("New password: ")
	if err != nil {
		return "", fmt.Errorf("read password: %w", err)
	}
	if err := auth.ValidatePassword(password); err != nil {
		return "", err
	}
	confirm, err := read("Confirm password: ")
	if err != nil {
		return "", fmt.Errorf("read password: %w", err)
	}
	if confirm != password {
		return "", errors.New("passwords do not match")
	}
	return password, nil
}
