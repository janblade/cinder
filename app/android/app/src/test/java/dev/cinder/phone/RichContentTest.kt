package dev.cinder.phone

import org.junit.Assert.*
import org.junit.Test

class RichContentTest {
    @Test fun abcFenceExtracted() {
        val p = splitAnswer("Here is a tune.\n```abc\nX:1\nT:Test\nK:C\nCDEF|\n```\nEnjoy!")
        assertEquals(3, p.size)
        assertEquals(Part.Text("Here is a tune."), p[0])
        assertEquals(Part.Abc("X:1\nT:Test\nK:C\nCDEF|"), p[1])
        assertEquals(Part.Text("Enjoy!"), p[2])
    }
    @Test fun unclosedFenceStaysText() {
        val p = splitAnswer("Tune:\n```abc\nX:1\nK:C")
        assertTrue(p.all { it is Part.Text })
    }
    @Test fun svgFenceAndBare() {
        val p = splitAnswer("```svg\n<svg viewBox=\"0 0 10 10\"></svg>\n```\nand <svg width=\"5\"><rect/></svg> done")
        assertEquals(Part.Svg("<svg viewBox=\"0 0 10 10\"></svg>"), p[0])
        assertTrue(p[1] is Part.Text); assertTrue(p[2] is Part.Svg); assertEquals(Part.Text(" done"), p[3])
    }
    @Test fun otherFencesUntouched() {
        val p = splitAnswer("```kotlin\nval a = 1\n```")
        assertEquals(listOf<Part>(Part.Text("```kotlin\nval a = 1\n```")), p)
    }
    @Test fun twoTunes() {
        val p = splitAnswer("```abc\nX:1\nK:C\nC|\n```\n```abc\nX:2\nK:G\nG|\n```")
        assertEquals(2, p.count { it is Part.Abc })
    }

    private fun clean(s: String) = sanitizeSvg(s)!!
    @Test fun svgScriptRemoved() {
        val s = clean("<svg xmlns=\"http://www.w3.org/2000/svg\"><script>alert(1)</script><rect width=\"5\" height=\"5\"/></svg>")
        assertFalse(s.contains("script", true)); assertTrue(s.contains("<rect"))
    }
    @Test fun svgForeignObjectAndEventsRemoved() {
        val s = clean("<svg onload=\"x()\"><foreignObject><div>hi</div></foreignObject><circle onclick='y()' r=\"3\"/></svg>")
        assertFalse(s.contains("foreignObject", true)); assertFalse(s.contains("onload", true)); assertFalse(s.contains("onclick", true)); assertTrue(s.contains("<circle"))
    }
    @Test fun svgExternalRefsRemoved() {
        val s = clean("<svg><image href=\"http://evil/x.png\"/><use xlink:href=\"http://evil/a.svg#b\"/><use href=\"#local\"/><rect style=\"fill:url(http://evil/p)\"/><rect fill=\"url(#grad)\"/></svg>")
        assertFalse(s.contains("evil")); assertTrue(s.contains("href=\"#local\"")); assertTrue(s.contains("url(#grad)"))
    }
    @Test fun svgDoctypeEntitiesRemoved() {
        val s = clean("<?xml version=\"1.0\"?><!DOCTYPE svg [<!ENTITY x SYSTEM \"file:///etc/passwd\">]><svg><text>&x;</text></svg>")
        assertFalse(s.contains("ENTITY", true)); assertFalse(s.contains("passwd"))
    }
    @Test fun svgRejectsNonSvgAndHuge() {
        assertNull(sanitizeSvg("<html></html>"))
        assertNull(sanitizeSvg("<svg>" + "a".repeat(SVG_MAX_BYTES) + "</svg>"))
        assertNull(sanitizeSvg("<svg><rect>"))
    }
}
