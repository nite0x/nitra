package task

import (
	"context"
	"database/sql"
	"errors"
	"strings"

	"github.com/nite0x/nitra/internal/model"
)

const deliveryColumns = `id,task_id,issue_id,request_id,fingerprint,comment,transition,status,comment_id,error,created_at,updated_at`

func scanDelivery(scan func(...any) error) (Delivery, error) {
	var d Delivery
	err := scan(&d.ID, &d.TaskID, &d.IssueID, &d.RequestID, &d.Fingerprint, &d.Comment, &d.Transition, &d.Status, &d.CommentID, &d.Error, &d.CreatedAt, &d.UpdatedAt)
	return d, err
}
func (s *Service) Delivery(ctx context.Context, id string) (Delivery, error) {
	d, err := scanDelivery(s.Store.DB.QueryRowContext(ctx, `SELECT `+deliveryColumns+` FROM task_deliveries WHERE id=?`, id).Scan)
	if errors.Is(err, sql.ErrNoRows) {
		err = missing("Delivery")
	}
	return d, err
}
func (s *Service) ReserveDelivery(ctx context.Context, taskID, requestID, issueID, comment, transition string) (Delivery, bool, error) {
	if requestID == "" || len(requestID) > 100 || len(comment) > 64000 || len(transition) > 300 || (strings.TrimSpace(comment) == "" && transition == "") {
		return Delivery{}, false, invalid("A delivery request ID and comment or status change are required")
	}
	fingerprint := hash([]string{taskID, issueID, comment, transition})
	tx, err := s.Store.DB.BeginTx(ctx, nil)
	if err != nil {
		return Delivery{}, false, err
	}
	defer tx.Rollback()
	d, err := scanDelivery(tx.QueryRowContext(ctx, `SELECT `+deliveryColumns+` FROM task_deliveries WHERE request_id=?`, requestID).Scan)
	if err == nil {
		if d.Fingerprint != fingerprint {
			return Delivery{}, false, conflict("Delivery request ID was used for another payload")
		}
		return d, false, nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return Delivery{}, false, err
	}
	d, err = scanDelivery(tx.QueryRowContext(ctx, `SELECT `+deliveryColumns+` FROM task_deliveries WHERE fingerprint=?`, fingerprint).Scan)
	if err == nil {
		return d, false, nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return Delivery{}, false, err
	}
	var outstanding int
	if err = tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM task_deliveries WHERE task_id=? AND issue_id=? AND status IN('pending','sending','uncertain')`, taskID, issueID).Scan(&outstanding); err != nil {
		return Delivery{}, false, err
	}
	if outstanding > 0 {
		return Delivery{}, false, conflict("Inspect the pending or uncertain writeback before delivering another result to this issue")
	}
	t, err := getTask(ctx, tx, taskID)
	if err != nil {
		return Delivery{}, false, err
	}
	if t.Status != "completed" {
		return Delivery{}, false, conflict("Accept the task before delivering its result")
	}
	var exists int
	err = tx.QueryRowContext(ctx, `SELECT 1 FROM task_issue_links WHERE task_id=? AND issue_id=?`, taskID, issueID).Scan(&exists)
	if errors.Is(err, sql.ErrNoRows) {
		return Delivery{}, false, invalid("Delivery issue is not linked to this task")
	}
	if err != nil {
		return Delivery{}, false, err
	}
	d = Delivery{ID: model.NewID(), TaskID: taskID, IssueID: issueID, RequestID: requestID, Fingerprint: fingerprint, Comment: comment, Transition: transition, Status: "pending", CreatedAt: now(), UpdatedAt: now()}
	_, err = tx.ExecContext(ctx, `INSERT INTO task_deliveries VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`, d.ID, d.TaskID, d.IssueID, d.RequestID, d.Fingerprint, d.Comment, d.Transition, d.Status, d.CommentID, d.Error, d.CreatedAt, d.UpdatedAt)
	if err != nil {
		return Delivery{}, false, err
	}
	if err = addEvent(ctx, tx, taskID, "delivery_reserved", d.ID); err != nil {
		return Delivery{}, false, err
	}
	if err = tx.Commit(); err != nil {
		return Delivery{}, false, err
	}
	return d, true, nil
}
func (s *Service) FinishDelivery(ctx context.Context, id, status, commentID, message string) error {
	switch status {
	case "sending", "succeeded", "failed", "uncertain":
	default:
		return invalid("Invalid delivery status")
	}
	d, err := s.Delivery(ctx, id)
	if err != nil {
		return err
	}
	if d.Status == "succeeded" {
		if status == "succeeded" {
			return nil
		}
		return conflict("Delivery already succeeded")
	}
	if commentID == "" {
		commentID = d.CommentID
	}
	_, err = s.Store.DB.ExecContext(ctx, `UPDATE task_deliveries SET status=?,comment_id=?,error=?,updated_at=? WHERE id=?`, status, commentID, bounded(message, 8000), now(), id)
	return err
}
func (s *Service) SetDeliveryCommentID(ctx context.Context, id, commentID string) error {
	if commentID == "" {
		return invalid("Comment receipt is required")
	}
	result, err := s.Store.DB.ExecContext(ctx, `UPDATE task_deliveries SET comment_id=?,updated_at=? WHERE id=? AND comment_id IN('',?)`, commentID, now(), id, commentID)
	if err != nil {
		return err
	}
	count, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if count == 0 {
		return conflict("Delivery has a different comment receipt or no longer exists")
	}
	return nil
}
func (s *Service) RetryDelivery(ctx context.Context, id string) (Delivery, error) {
	d, err := s.Delivery(ctx, id)
	if err != nil {
		return d, err
	}
	if d.Status != "failed" {
		return d, conflict("Only a confirmed failed writeback can be retried; inspect uncertain writes remotely")
	}
	res, err := s.Store.DB.ExecContext(ctx, `UPDATE task_deliveries SET status='pending',error='',updated_at=? WHERE id=? AND status='failed'`, now(), id)
	if err != nil {
		return d, err
	}
	n, err := res.RowsAffected()
	if err != nil {
		return d, err
	}
	if n == 0 {
		return d, conflict("Delivery is already being retried")
	}
	return s.Delivery(ctx, id)
}
func (s *Service) ResolveUncertainDelivery(ctx context.Context, taskID, id, outcome string, confirmed bool) error {
	if !confirmed || (outcome != "succeeded" && outcome != "failed") {
		return invalid("Confirm tracker inspection and select succeeded or failed")
	}
	tx, err := s.Store.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	d, err := scanDelivery(tx.QueryRowContext(ctx, `SELECT `+deliveryColumns+` FROM task_deliveries WHERE id=? AND task_id=?`, id, taskID).Scan)
	if errors.Is(err, sql.ErrNoRows) {
		return missing("Delivery")
	}
	if err != nil {
		return err
	}
	if d.Status != "uncertain" {
		return conflict("Only uncertain writebacks need explicit resolution")
	}
	_, err = tx.ExecContext(ctx, `UPDATE task_deliveries SET status=?,error='User inspected the tracker and explicitly resolved the uncertain writeback',updated_at=? WHERE id=? AND status='uncertain'`, outcome, now(), id)
	if err != nil {
		return err
	}
	if err = addEvent(ctx, tx, taskID, "delivery_uncertainty_resolved", id+" "+outcome); err != nil {
		return err
	}
	return tx.Commit()
}
