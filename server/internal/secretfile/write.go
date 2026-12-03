package secretfile

import (
	"os"
	"path/filepath"
)

// WriteAtomic writes data to a unique temp file in the same directory and
// renames it over path. A fixed temp name would let two rotations truncate each
// other's file and leave a mixed key behind; os.CreateTemp gives each writer
// its own file and the rename is the atomic publish point. The temp name is
// hidden and carries a random suffix.
func WriteAtomic(path string, data []byte) error {
	dir := filepath.Dir(path)
	file, err := os.CreateTemp(dir, "."+filepath.Base(path)+".tmp-*")
	if err != nil {
		return err
	}
	tmp := file.Name()
	remove := func() {
		_ = file.Close()
		_ = os.Remove(tmp)
	}
	if err := file.Chmod(0o600); err != nil {
		remove()
		return err
	}
	if _, err := file.Write(data); err != nil {
		remove()
		return err
	}
	if err := file.Sync(); err != nil {
		remove()
		return err
	}
	if err := file.Close(); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	if err := os.Rename(tmp, path); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	return nil
}
