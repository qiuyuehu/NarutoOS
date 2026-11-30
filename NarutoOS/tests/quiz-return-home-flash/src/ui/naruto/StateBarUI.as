package ui.naruto
{
    import flash.display.MovieClip;
    import flash.display.Sprite;

    public final class StateBarUI extends MovieClip
    {
        public const gohome:MovieClip = new MovieClip();

        public function StateBarUI()
        {
            gohome.name = "gohome";
            gohome.addChild(new Sprite());
            addChild(gohome);
        }
    }
}
