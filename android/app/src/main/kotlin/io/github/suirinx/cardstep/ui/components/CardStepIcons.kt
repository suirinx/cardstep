package io.github.suirinx.cardstep.ui.components

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PathFillType
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.PathBuilder
import androidx.compose.ui.graphics.vector.path
import androidx.compose.ui.unit.dp

/**
 * Curated, zero-dependency 24x24 vector icon set replacing `material-icons-extended`.
 * Every icon is lazily built on first use and cached for the process lifetime.
 */
object CardStepIcons {

    private val FILL = SolidColor(Color.Black)

    private inline fun icon(
        name: String,
        autoMirror: Boolean = false,
        crossinline draw: ImageVector.Builder.() -> Unit,
    ): ImageVector = ImageVector.Builder(
        name = "CardStep.$name",
        defaultWidth = 24.dp,
        defaultHeight = 24.dp,
        viewportWidth = 24f,
        viewportHeight = 24f,
        autoMirror = autoMirror,
    ).apply(draw).build()

    private inline fun ImageVector.Builder.filled(
        fillType: PathFillType = PathFillType.NonZero,
        crossinline block: PathBuilder.() -> Unit,
    ) {
        path(fill = FILL, pathFillType = fillType, pathBuilder = block)
    }

    private inline fun ImageVector.Builder.stroked(
        strokeWidth: Float = 2f,
        crossinline block: PathBuilder.() -> Unit,
    ) {
        path(
            stroke = FILL,
            strokeLineWidth = strokeWidth,
            strokeLineCap = StrokeCap.Round,
            strokeLineJoin = StrokeJoin.Round,
            pathBuilder = block,
        )
    }

    private fun PathBuilder.roundRect(l: Float, t: Float, r: Float, b: Float, rad: Float) {
        moveTo(l + rad, t)
        lineTo(r - rad, t)
        quadTo(r, t, r, t + rad)
        lineTo(r, b - rad)
        quadTo(r, b, r - rad, b)
        lineTo(l + rad, b)
        quadTo(l, b, l, b - rad)
        lineTo(l, t + rad)
        quadTo(l, t, l + rad, t)
        close()
    }

    private fun PathBuilder.circle(cx: Float, cy: Float, r: Float) {
        moveTo(cx + r, cy)
        arcTo(r, r, 0f, isMoreThanHalf = true, isPositiveArc = false, cx - r, cy)
        arcTo(r, r, 0f, isMoreThanHalf = true, isPositiveArc = false, cx + r, cy)
        close()
    }

    val Dashboard: ImageVector by lazy {
        icon("Dashboard") {
            filled {
                roundRect(3f, 3f, 11f, 13f, 2f)
                roundRect(13f, 3f, 21f, 9f, 2f)
                roundRect(13f, 11f, 21f, 21f, 2f)
                roundRect(3f, 15f, 11f, 21f, 2f)
            }
        }
    }

    val CreditCard: ImageVector by lazy {
        icon("CreditCard") {
            stroked(2f) {
                roundRect(2.5f, 5f, 21.5f, 19f, 2.5f)
                moveTo(2.5f, 10f)
                lineTo(21.5f, 10f)
                moveTo(6.5f, 15f)
                lineTo(10.5f, 15f)
            }
        }
    }

    val AddCard: ImageVector by lazy {
        icon("AddCard") {
            stroked(2f) {
                moveTo(21.5f, 11.5f)
                lineTo(21.5f, 7.5f)
                quadTo(21.5f, 5f, 19f, 5f)
                lineTo(5f, 5f)
                quadTo(2.5f, 5f, 2.5f, 7.5f)
                lineTo(2.5f, 16.5f)
                quadTo(2.5f, 19f, 5f, 19f)
                lineTo(13f, 19f)
                moveTo(2.5f, 10f)
                lineTo(21.5f, 10f)
                moveTo(18.5f, 14.5f)
                lineTo(18.5f, 20.5f)
                moveTo(15.5f, 17.5f)
                lineTo(21.5f, 17.5f)
            }
        }
    }

    val ReceiptLong: ImageVector by lazy {
        icon("ReceiptLong", autoMirror = true) {
            stroked(2f) {
                moveTo(5.5f, 3.5f)
                lineTo(18.5f, 3.5f)
                lineTo(18.5f, 20.5f)
                lineTo(16f, 18.7f)
                lineTo(13.5f, 20.5f)
                lineTo(11f, 18.7f)
                lineTo(8.5f, 20.5f)
                lineTo(5.5f, 18.7f)
                close()
                moveTo(9f, 8.5f)
                lineTo(15f, 8.5f)
                moveTo(9f, 12f)
                lineTo(15f, 12f)
                moveTo(9f, 15.5f)
                lineTo(12.5f, 15.5f)
            }
        }
    }

    val MoreHoriz: ImageVector by lazy {
        icon("MoreHoriz") {
            filled {
                circle(6f, 12f, 2f)
                circle(12f, 12f, 2f)
                circle(18f, 12f, 2f)
            }
        }
    }

    val Visibility: ImageVector by lazy {
        icon("Visibility") {
            stroked(2f) {
                moveTo(2.2f, 12f)
                curveTo(4.6f, 7.5f, 8.2f, 5.5f, 12f, 5.5f)
                curveTo(15.8f, 5.5f, 19.4f, 7.5f, 21.8f, 12f)
                curveTo(19.4f, 16.5f, 15.8f, 18.5f, 12f, 18.5f)
                curveTo(8.2f, 18.5f, 4.6f, 16.5f, 2.2f, 12f)
                close()
                circle(12f, 12f, 3f)
            }
        }
    }

    val VisibilityOff: ImageVector by lazy {
        icon("VisibilityOff") {
            stroked(2f) {
                moveTo(3.5f, 3.5f)
                lineTo(20.5f, 20.5f)
                moveTo(9.9f, 5.8f)
                curveTo(10.6f, 5.6f, 11.3f, 5.5f, 12f, 5.5f)
                curveTo(15.8f, 5.5f, 19.4f, 7.5f, 21.8f, 12f)
                curveTo(20.9f, 13.7f, 19.7f, 15.1f, 18.3f, 16.2f)
                moveTo(6.3f, 7.4f)
                curveTo(4.6f, 8.5f, 3.2f, 10.1f, 2.2f, 12f)
                curveTo(4.6f, 16.5f, 8.2f, 18.5f, 12f, 18.5f)
                curveTo(13.4f, 18.5f, 14.8f, 18.2f, 16f, 17.6f)
                moveTo(10f, 10.2f)
                curveTo(9.4f, 10.8f, 9f, 11.4f, 9f, 12f)
                curveTo(9f, 13.7f, 10.3f, 15f, 12f, 15f)
                curveTo(12.6f, 15f, 13.2f, 14.7f, 13.7f, 14.3f)
            }
        }
    }

    val Lock: ImageVector by lazy {
        icon("Lock") {
            stroked(2f) {
                roundRect(5f, 10.5f, 19f, 20.5f, 2.5f)
                moveTo(8f, 10.5f)
                lineTo(8f, 7.5f)
                arcTo(4f, 4f, 0f, isMoreThanHalf = false, isPositiveArc = true, 16f, 7.5f)
                lineTo(16f, 10.5f)
            }
            filled {
                circle(12f, 15.5f, 1.5f)
            }
        }
    }

    val Fingerprint: ImageVector by lazy {
        icon("Fingerprint") {
            stroked(1.9f) {
                moveTo(7.2f, 6.2f)
                curveTo(8.6f, 5.1f, 10.3f, 4.5f, 12f, 4.5f)
                curveTo(16.1f, 4.5f, 19.5f, 7.9f, 19.5f, 12f)
                curveTo(19.5f, 14.5f, 19.1f, 16.5f, 18.3f, 18.5f)
                moveTo(4.8f, 10.2f)
                curveTo(5.6f, 7.1f, 8.5f, 4.8f, 12f, 4.8f)
                moveTo(5.5f, 16.5f)
                curveTo(5.1f, 15.1f, 4.9f, 13.6f, 4.9f, 12f)
                moveTo(8.2f, 18.8f)
                curveTo(7.8f, 16.7f, 7.6f, 14.4f, 7.6f, 12f)
                curveTo(7.6f, 9.6f, 9.6f, 7.6f, 12f, 7.6f)
                curveTo(14.4f, 7.6f, 16.4f, 9.6f, 16.4f, 12f)
                curveTo(16.4f, 14.5f, 15.9f, 17f, 14.7f, 19.5f)
                moveTo(11.6f, 19.8f)
                curveTo(10.8f, 17.5f, 10.6f, 14.8f, 10.6f, 12f)
                curveTo(10.6f, 11.2f, 11.2f, 10.6f, 12f, 10.6f)
                curveTo(12.8f, 10.6f, 13.4f, 11.2f, 13.4f, 12f)
                curveTo(13.4f, 14.3f, 13.1f, 16.4f, 12.4f, 18.2f)
            }
        }
    }

    val Add: ImageVector by lazy {
        icon("Add") {
            stroked(2.2f) {
                moveTo(12f, 5f)
                lineTo(12f, 19f)
                moveTo(5f, 12f)
                lineTo(19f, 12f)
            }
        }
    }

    val Close: ImageVector by lazy {
        icon("Close") {
            stroked(2.2f) {
                moveTo(6f, 6f)
                lineTo(18f, 18f)
                moveTo(18f, 6f)
                lineTo(6f, 18f)
            }
        }
    }

    val Archive: ImageVector by lazy {
        icon("Archive") {
            stroked(2f) {
                roundRect(3f, 4f, 21f, 8.5f, 1.5f)
                moveTo(4.5f, 8.5f)
                lineTo(4.5f, 18.5f)
                quadTo(4.5f, 20f, 6f, 20f)
                lineTo(18f, 20f)
                quadTo(19.5f, 20f, 19.5f, 18.5f)
                lineTo(19.5f, 8.5f)
                moveTo(12f, 11.5f)
                lineTo(12f, 16.8f)
                moveTo(9.5f, 14.3f)
                lineTo(12f, 16.8f)
                lineTo(14.5f, 14.3f)
            }
        }
    }

    val Unarchive: ImageVector by lazy {
        icon("Unarchive") {
            stroked(2f) {
                roundRect(3f, 4f, 21f, 8.5f, 1.5f)
                moveTo(4.5f, 8.5f)
                lineTo(4.5f, 18.5f)
                quadTo(4.5f, 20f, 6f, 20f)
                lineTo(18f, 20f)
                quadTo(19.5f, 20f, 19.5f, 18.5f)
                lineTo(19.5f, 8.5f)
                moveTo(12f, 16.8f)
                lineTo(12f, 11.5f)
                moveTo(9.5f, 14f)
                lineTo(12f, 11.5f)
                lineTo(14.5f, 14f)
            }
        }
    }

    val DeleteOutline: ImageVector by lazy {
        icon("DeleteOutline") {
            stroked(2f) {
                moveTo(4f, 6.5f)
                lineTo(20f, 6.5f)
                moveTo(9.5f, 6.5f)
                lineTo(9.5f, 4.5f)
                quadTo(9.5f, 3.5f, 10.5f, 3.5f)
                lineTo(13.5f, 3.5f)
                quadTo(14.5f, 3.5f, 14.5f, 4.5f)
                lineTo(14.5f, 6.5f)
                moveTo(6.5f, 6.5f)
                lineTo(7.4f, 19f)
                quadTo(7.5f, 20.5f, 9f, 20.5f)
                lineTo(15f, 20.5f)
                quadTo(16.5f, 20.5f, 16.6f, 19f)
                lineTo(17.5f, 6.5f)
                moveTo(10f, 10.5f)
                lineTo(10f, 16.5f)
                moveTo(14f, 10.5f)
                lineTo(14f, 16.5f)
            }
        }
    }

    val Edit: ImageVector by lazy {
        icon("Edit") {
            stroked(2f) {
                moveTo(4f, 20f)
                lineTo(8.2f, 19.2f)
                lineTo(19.1f, 8.3f)
                quadTo(20.1f, 7.3f, 19.1f, 6.3f)
                lineTo(17.7f, 4.9f)
                quadTo(16.7f, 3.9f, 15.7f, 4.9f)
                lineTo(4.8f, 15.8f)
                close()
                moveTo(13.8f, 6.8f)
                lineTo(17.2f, 10.2f)
            }
        }
    }

    val Payments: ImageVector by lazy {
        icon("Payments") {
            stroked(2f) {
                roundRect(2.5f, 5.5f, 18.5f, 15.5f, 2f)
                circle(10.5f, 10.5f, 2.3f)
                moveTo(6f, 19f)
                lineTo(19.5f, 19f)
                quadTo(21.5f, 19f, 21.5f, 17f)
                lineTo(21.5f, 9.5f)
            }
        }
    }

    val Undo: ImageVector by lazy {
        icon("Undo", autoMirror = true) {
            stroked(2f) {
                moveTo(9f, 7f)
                lineTo(4.5f, 11.5f)
                lineTo(9f, 16f)
                moveTo(5.5f, 11.5f)
                lineTo(14.5f, 11.5f)
                curveTo(17.8f, 11.5f, 20f, 13.7f, 20f, 16.5f)
                curveTo(20f, 17.6f, 19.6f, 18.5f, 19f, 19.2f)
            }
        }
    }

    val ArrowBack: ImageVector by lazy {
        icon("ArrowBack", autoMirror = true) {
            stroked(2.2f) {
                moveTo(19f, 12f)
                lineTo(5f, 12f)
                moveTo(11f, 6f)
                lineTo(5f, 12f)
                lineTo(11f, 18f)
            }
        }
    }

    val ChevronRight: ImageVector by lazy {
        icon("ChevronRight", autoMirror = true) {
            stroked(2.2f) {
                moveTo(9.5f, 6f)
                lineTo(15.5f, 12f)
                lineTo(9.5f, 18f)
            }
        }
    }

    val ExpandLess: ImageVector by lazy {
        icon("ExpandLess") {
            stroked(2.2f) {
                moveTo(6f, 14.5f)
                lineTo(12f, 8.5f)
                lineTo(18f, 14.5f)
            }
        }
    }

    val ExpandMore: ImageVector by lazy {
        icon("ExpandMore") {
            stroked(2.2f) {
                moveTo(6f, 9.5f)
                lineTo(12f, 15.5f)
                lineTo(18f, 9.5f)
            }
        }
    }

    val Backup: ImageVector by lazy {
        icon("Backup") {
            stroked(2f) {
                moveTo(7.2f, 18.5f)
                lineTo(6.5f, 18.5f)
                curveTo(4f, 18.5f, 2.5f, 16.7f, 2.5f, 14.4f)
                curveTo(2.5f, 12.2f, 4.1f, 10.5f, 6.2f, 10.3f)
                curveTo(6.9f, 7.2f, 9.5f, 5f, 12.6f, 5f)
                curveTo(16f, 5f, 18.7f, 7.5f, 19.1f, 10.8f)
                curveTo(20.6f, 11.4f, 21.5f, 12.8f, 21.5f, 14.5f)
                curveTo(21.5f, 16.8f, 19.8f, 18.5f, 17.5f, 18.5f)
                lineTo(16.8f, 18.5f)
                moveTo(12f, 19f)
                lineTo(12f, 11.5f)
                moveTo(9f, 14.5f)
                lineTo(12f, 11.5f)
                lineTo(15f, 14.5f)
            }
        }
    }

    val CloudUpload: ImageVector by lazy {
        Backup
    }

    val CloudDownload: ImageVector by lazy {
        icon("CloudDownload") {
            stroked(2f) {
                moveTo(7.2f, 18.5f)
                lineTo(6.5f, 18.5f)
                curveTo(4f, 18.5f, 2.5f, 16.7f, 2.5f, 14.4f)
                curveTo(2.5f, 12.2f, 4.1f, 10.5f, 6.2f, 10.3f)
                curveTo(6.9f, 7.2f, 9.5f, 5f, 12.6f, 5f)
                curveTo(16f, 5f, 18.7f, 7.5f, 19.1f, 10.8f)
                curveTo(20.6f, 11.4f, 21.5f, 12.8f, 21.5f, 14.5f)
                curveTo(21.5f, 16.8f, 19.8f, 18.5f, 17.5f, 18.5f)
                lineTo(16.8f, 18.5f)
                moveTo(12f, 11.5f)
                lineTo(12f, 19f)
                moveTo(9f, 16f)
                lineTo(12f, 19f)
                lineTo(15f, 16f)
            }
        }
    }

    val FolderOpen: ImageVector by lazy {
        icon("FolderOpen") {
            stroked(2f) {
                moveTo(3f, 6.5f)
                quadTo(3f, 5f, 4.5f, 5f)
                lineTo(9.2f, 5f)
                lineTo(11f, 7.2f)
                lineTo(19f, 7.2f)
                quadTo(20.5f, 7.2f, 20.5f, 8.7f)
                lineTo(20.5f, 10.5f)
                moveTo(3f, 6.5f)
                lineTo(3f, 17.5f)
                quadTo(3f, 19f, 4.5f, 19f)
                lineTo(18.5f, 19f)
                lineTo(21f, 11.5f)
                lineTo(6.2f, 11.5f)
                lineTo(3.5f, 18.5f)
            }
        }
    }

    val CalendarMonth: ImageVector by lazy {
        icon("CalendarMonth") {
            stroked(2f) {
                roundRect(3.5f, 5f, 20.5f, 20.5f, 2.5f)
                moveTo(8f, 3f)
                lineTo(8f, 6.5f)
                moveTo(16f, 3f)
                lineTo(16f, 6.5f)
                moveTo(3.5f, 10f)
                lineTo(20.5f, 10f)
            }
            filled {
                circle(8.5f, 13.8f, 1.1f)
                circle(12f, 13.8f, 1.1f)
                circle(15.5f, 13.8f, 1.1f)
                circle(8.5f, 17.2f, 1.1f)
                circle(12f, 17.2f, 1.1f)
            }
        }
    }

    val CheckCircle: ImageVector by lazy {
        icon("CheckCircle") {
            stroked(2f) {
                circle(12f, 12f, 9f)
                moveTo(8.2f, 12.2f)
                lineTo(10.8f, 14.8f)
                lineTo(16f, 9.5f)
            }
        }
    }

    val CloudSync: ImageVector by lazy {
        icon("CloudSync") {
            stroked(2f) {
                moveTo(6.5f, 17.5f)
                curveTo(4f, 17.5f, 2.5f, 15.8f, 2.5f, 13.6f)
                curveTo(2.5f, 11.5f, 4.1f, 9.8f, 6.2f, 9.6f)
                curveTo(6.9f, 6.5f, 9.6f, 4.5f, 12.7f, 4.5f)
                curveTo(16.1f, 4.5f, 18.8f, 7f, 19.1f, 10.2f)
                curveTo(20.6f, 10.8f, 21.5f, 12.1f, 21.5f, 13.8f)
                curveTo(21.5f, 15.9f, 19.9f, 17.5f, 17.8f, 17.5f)
                moveTo(9.2f, 15.5f)
                curveTo(9.8f, 14f, 11f, 13.2f, 12.4f, 13.2f)
                curveTo(13.6f, 13.2f, 14.6f, 13.8f, 15.2f, 14.7f)
                moveTo(15.2f, 12.6f)
                lineTo(15.3f, 14.8f)
                lineTo(13.2f, 14.8f)
                moveTo(14.8f, 17.5f)
                curveTo(14.2f, 19f, 13f, 19.8f, 11.6f, 19.8f)
                curveTo(10.4f, 19.8f, 9.4f, 19.2f, 8.8f, 18.3f)
                moveTo(8.8f, 20.4f)
                lineTo(8.7f, 18.2f)
                lineTo(10.8f, 18.2f)
            }
        }
    }

    val Download: ImageVector by lazy {
        icon("Download") {
            stroked(2f) {
                moveTo(12f, 4f)
                lineTo(12f, 15f)
                moveTo(7.5f, 10.8f)
                lineTo(12f, 15.3f)
                lineTo(16.5f, 10.8f)
                moveTo(4.5f, 18.5f)
                lineTo(19.5f, 18.5f)
            }
        }
    }

    val MenuBook: ImageVector by lazy {
        icon("MenuBook", autoMirror = true) {
            stroked(2f) {
                moveTo(12f, 6.5f)
                curveTo(10f, 5.2f, 7f, 4.8f, 3.5f, 5.5f)
                lineTo(3.5f, 18.5f)
                curveTo(7f, 17.8f, 10f, 18.2f, 12f, 19.5f)
                curveTo(14f, 18.2f, 17f, 17.8f, 20.5f, 18.5f)
                lineTo(20.5f, 5.5f)
                curveTo(17f, 4.8f, 14f, 5.2f, 12f, 6.5f)
                close()
                moveTo(12f, 6.5f)
                lineTo(12f, 19.5f)
            }
        }
    }

    val Notifications: ImageVector by lazy {
        icon("Notifications") {
            stroked(2f) {
                moveTo(6.5f, 16f)
                lineTo(17.5f, 16f)
                lineTo(16.2f, 14f)
                lineTo(16.2f, 10f)
                curveTo(16.2f, 7.2f, 14.3f, 5.2f, 12f, 5.2f)
                curveTo(9.7f, 5.2f, 7.8f, 7.2f, 7.8f, 10f)
                lineTo(7.8f, 14f)
                close()
                moveTo(10.2f, 19f)
                curveTo(10.6f, 19.8f, 11.2f, 20.2f, 12f, 20.2f)
                curveTo(12.8f, 20.2f, 13.4f, 19.8f, 13.8f, 19f)
                moveTo(12f, 3.5f)
                lineTo(12f, 5f)
            }
        }
    }

    val NotificationsActive: ImageVector by lazy {
        icon("NotificationsActive") {
            stroked(2f) {
                moveTo(6.5f, 16f)
                lineTo(17.5f, 16f)
                lineTo(16.2f, 14f)
                lineTo(16.2f, 10f)
                curveTo(16.2f, 7.2f, 14.3f, 5.2f, 12f, 5.2f)
                curveTo(9.7f, 5.2f, 7.8f, 7.2f, 7.8f, 10f)
                lineTo(7.8f, 14f)
                close()
                moveTo(10.2f, 19f)
                curveTo(10.6f, 19.8f, 11.2f, 20.2f, 12f, 20.2f)
                curveTo(12.8f, 20.2f, 13.4f, 19.8f, 13.8f, 19f)
                moveTo(5f, 5.5f)
                curveTo(3.8f, 6.8f, 3.1f, 8.4f, 3f, 10.2f)
                moveTo(19f, 5.5f)
                curveTo(20.2f, 6.8f, 20.9f, 8.4f, 21f, 10.2f)
            }
        }
    }

    val Security: ImageVector by lazy {
        icon("Security") {
            stroked(2f) {
                moveTo(12f, 3f)
                lineTo(4.5f, 6f)
                lineTo(4.5f, 11.5f)
                curveTo(4.5f, 16.2f, 7.7f, 19.6f, 12f, 21f)
                curveTo(16.3f, 19.6f, 19.5f, 16.2f, 19.5f, 11.5f)
                lineTo(19.5f, 6f)
                close()
                moveTo(9f, 12.2f)
                lineTo(11.1f, 14.3f)
                lineTo(15.2f, 10f)
            }
        }
    }

    val Sync: ImageVector by lazy {
        icon("Sync") {
            stroked(2f) {
                moveTo(18.5f, 10f)
                curveTo(17.7f, 6.9f, 15.1f, 4.8f, 12f, 4.8f)
                curveTo(9.2f, 4.8f, 6.9f, 6.4f, 5.8f, 8.8f)
                moveTo(19.5f, 6.2f)
                lineTo(18.7f, 10.2f)
                lineTo(14.8f, 9.4f)
                moveTo(5.5f, 14f)
                curveTo(6.3f, 17.1f, 8.9f, 19.2f, 12f, 19.2f)
                curveTo(14.8f, 19.2f, 17.1f, 17.6f, 18.2f, 15.2f)
                moveTo(4.5f, 17.8f)
                lineTo(5.3f, 13.8f)
                lineTo(9.2f, 14.6f)
            }
        }
    }

    val SystemUpdate: ImageVector by lazy {
        icon("SystemUpdate") {
            stroked(2f) {
                roundRect(6.5f, 2.5f, 17.5f, 21.5f, 2.2f)
                moveTo(12f, 8f)
                lineTo(12f, 15.5f)
                moveTo(9.2f, 12.7f)
                lineTo(12f, 15.5f)
                lineTo(14.8f, 12.7f)
                moveTo(10.5f, 18.5f)
                lineTo(13.5f, 18.5f)
            }
        }
    }

    val Wifi: ImageVector by lazy {
        icon("Wifi") {
            stroked(2f) {
                moveTo(3f, 9.5f)
                curveTo(8f, 4.8f, 16f, 4.8f, 21f, 9.5f)
                moveTo(6.2f, 13f)
                curveTo(9.5f, 10f, 14.5f, 10f, 17.8f, 13f)
                moveTo(9.3f, 16.2f)
                curveTo(10.8f, 14.9f, 13.2f, 14.9f, 14.7f, 16.2f)
            }
            filled {
                circle(12f, 19f, 1.3f)
            }
        }
    }

    val AutoAwesome: ImageVector by lazy {
        icon("AutoAwesome") {
            filled {
                // Primary 4-point star
                moveTo(11f, 3f)
                lineTo(12.9f, 8.6f)
                lineTo(18.5f, 10.5f)
                lineTo(12.9f, 12.4f)
                lineTo(11f, 18f)
                lineTo(9.1f, 12.4f)
                lineTo(3.5f, 10.5f)
                lineTo(9.1f, 8.6f)
                close()
                // Accent sparkle
                moveTo(18.5f, 14f)
                lineTo(19.4f, 16.6f)
                lineTo(22f, 17.5f)
                lineTo(19.4f, 18.4f)
                lineTo(18.5f, 21f)
                lineTo(17.6f, 18.4f)
                lineTo(15f, 17.5f)
                lineTo(17.6f, 16.6f)
                close()
            }
        }
    }

    val Restore: ImageVector by lazy {
        icon("Restore") {
            stroked(2f) {
                moveTo(5.2f, 8.2f)
                curveTo(6.6f, 5.7f, 9.2f, 4.2f, 12.2f, 4.2f)
                curveTo(16.6f, 4.2f, 20.2f, 7.8f, 20.2f, 12.2f)
                curveTo(20.2f, 16.6f, 16.6f, 20.2f, 12.2f, 20.2f)
                curveTo(8.6f, 20.2f, 5.6f, 17.8f, 4.6f, 14.5f)
                moveTo(4.2f, 4.5f)
                lineTo(4.9f, 8.7f)
                lineTo(9.1f, 8f)
                moveTo(12.2f, 8.2f)
                lineTo(12.2f, 12.4f)
                lineTo(15.2f, 14.2f)
            }
        }
    }

    val WarningAmber: ImageVector by lazy {
        icon("WarningAmber") {
            stroked(2f) {
                moveTo(10.8f, 4.4f)
                curveTo(11.3f, 3.5f, 12.7f, 3.5f, 13.2f, 4.4f)
                lineTo(20.8f, 17.8f)
                curveTo(21.3f, 18.7f, 20.7f, 19.8f, 19.6f, 19.8f)
                lineTo(4.4f, 19.8f)
                curveTo(3.3f, 19.8f, 2.7f, 18.7f, 3.2f, 17.8f)
                close()
                moveTo(12f, 9.2f)
                lineTo(12f, 13.5f)
            }
            filled {
                circle(12f, 16.6f, 1.1f)
            }
        }
    }
}
