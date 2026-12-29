# Windows Feature Hub backup and recovery

Keep the plugin ID `local.feature-hub` by installing a local folder (installing directly from GitHub can use a different publisher key). Never uninstall to downgrade: Orca uninstall deletes saved plugin data.

Run from the official checkout or release folder in PowerShell. These commands use a new backup directory; select a distinct name per run:

```powershell
$backup = Join-Path $env:APPDATA ('orca/plugin-backups/feature-hub-' + (Get-Date -Format yyyyMMdd-HHmmss))
.\scripts\windows-delivery-recovery.ps1 -Mode Backup -BackupPath $backup
.\scripts\windows-delivery-recovery.ps1 -Mode Verify -BackupPath $backup
.\scripts\windows-delivery-recovery.ps1 -Mode Rehearse -BackupPath $backup
```

`payload` holds the immutable installed package, install pointer, approval/source lock data, plugin storage and panel bindings, plugin configuration if present, and filesystem ACL records. `SHA256.json` is kept outside the payload and includes each file’s length and SHA-256. A backup without `COMPLETE` is not usable. The script rejects detected changes during snapshotting; close the plugin panel and try a new directory if it reports a changing file. `Rehearse` restores the copy to a separate scratch directory, compares all hashes, reads the feature-state schema, and validates the recovered package in Orca without changing the live installation.

To restore v0.2.14 code while preserving today's data, set `$backup` to a verified v0.2.14 backup and `$recovery` to the full path of the current recovery script. If you installed v0.2.15 from its source archive, use the `windows-delivery-recovery.ps1` asset attached to the v0.2.15 Release.

```powershell
& $recovery -Mode Rollback -BackupPath $backup -ConfirmRollback 'ROLLBACK 0.2.14'
orca plugin list --environment local --json
```

Rollback first saves a verified copy of the currently installed package and data to a new `-before-rollback-...` directory. It uses Orca’s install command to restore the verified local package and confirms the original content hash. It does not overwrite live storage, delete the newer delivery ledger, or replace the global plugins lock file. Keep the backup folder available; Orca records the folder used for installation as its source. The old runtime reads the existing feature state and ignores the newer delivery ledger.

Only restore historical data if you explicitly want to replace the live card state. Fully quit Orca first. Verify the chosen old and post-upgrade backup directories. Move `%APPDATA%\orca\plugins-data\local.feature-hub` to a new, unused sibling name, then copy `payload\data` from the chosen backup to `%APPDATA%\orca\plugins-data\local.feature-hub`; do not paste over an existing directory. Restore `payload\config` only if needed, moving the current `%USERPROFILE%\.config\orca-feature-hub` out of the way first. Restart Orca, verify cards/bindings, and retain both copies. This data restore does not undo Git pushes or resend Bot messages. Reconcile any work that continued after the snapshot before acting on the restored cards.
